-- NexTrack Stage 1C: immutable inventory opening ledger and valuation buckets.
begin;

insert into public.capabilities(code, description)
values
  ('inventory.read', 'Read inventory balances and movement history'),
  ('inventory.opening.post', 'Post the one-time opening inventory for a business location')
on conflict (code) do update set description = excluded.description;

insert into public.role_capabilities(role, capability_code)
values
  ('owner', 'inventory.read'),
  ('staff', 'inventory.read'),
  ('owner', 'inventory.opening.post')
on conflict do nothing;

create table public.inventory_opening_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  location_id uuid not null,
  operation_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  request_payload jsonb not null,
  line_count integer not null check (line_count > 0),
  result jsonb not null,
  posted_at timestamptz not null default now(),
  constraint inventory_opening_sessions_location_fk
    foreign key (business_id, location_id)
    references public.business_locations(business_id, id) on delete restrict,
  constraint inventory_opening_sessions_once_per_location
    unique (business_id, location_id),
  constraint inventory_opening_sessions_actor_operation
    unique (actor_user_id, operation_id)
);

create table public.inventory_balances (
  business_id uuid not null,
  location_id uuid not null,
  product_id uuid not null,
  sellable_valued_qty numeric(30,12) not null default 0 check (sellable_valued_qty >= 0),
  sellable_unvalued_qty numeric(30,12) not null default 0 check (sellable_unvalued_qty >= 0),
  quarantined_valued_qty numeric(30,12) not null default 0 check (quarantined_valued_qty >= 0),
  quarantined_unvalued_qty numeric(30,12) not null default 0 check (quarantined_unvalued_qty >= 0),
  carrying_value numeric(30,8) not null default 0 check (carrying_value >= 0),
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  primary key (business_id, location_id, product_id),
  constraint inventory_balances_location_fk
    foreign key (business_id, location_id)
    references public.business_locations(business_id, id) on delete restrict,
  constraint inventory_balances_product_fk
    foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict
);

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  location_id uuid not null,
  product_id uuid not null,
  movement_type text not null check (movement_type in ('opening_balance')),
  operation_id uuid not null,
  base_unit_id uuid not null,
  sellable_valued_delta numeric(30,12) not null default 0,
  sellable_unvalued_delta numeric(30,12) not null default 0,
  quarantined_valued_delta numeric(30,12) not null default 0,
  quarantined_unvalued_delta numeric(30,12) not null default 0,
  carrying_value_delta numeric(30,8) not null default 0,
  valuation_basis text check (valuation_basis is null or valuation_basis in ('supplier_invoice','historical_record','owner_estimate','donation','other')),
  valuation_note text,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint inventory_movements_location_fk
    foreign key (business_id, location_id)
    references public.business_locations(business_id, id) on delete restrict,
  constraint inventory_movements_product_fk
    foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict,
  constraint inventory_movements_base_unit_fk
    foreign key (business_id, base_unit_id)
    references public.measurement_units(business_id, id) on delete restrict,
  constraint inventory_movements_operation_product_unique
    unique (business_id, operation_id, product_id),
  constraint inventory_movements_nonzero
    check (
      sellable_valued_delta <> 0 or sellable_unvalued_delta <> 0
      or quarantined_valued_delta <> 0 or quarantined_unvalued_delta <> 0
      or carrying_value_delta <> 0
    )
);

create index inventory_movements_product_history_idx
  on public.inventory_movements(business_id, location_id, product_id, created_at desc, id);
create index inventory_movements_operation_idx
  on public.inventory_movements(business_id, operation_id);

create view public.inventory_balance_summary
with (security_invoker = true)
as
select
  b.business_id,
  b.location_id,
  b.product_id,
  b.sellable_valued_qty,
  b.sellable_unvalued_qty,
  b.quarantined_valued_qty,
  b.quarantined_unvalued_qty,
  (b.sellable_valued_qty + b.sellable_unvalued_qty
   + b.quarantined_valued_qty + b.quarantined_unvalued_qty) as physical_on_hand_qty,
  (b.sellable_valued_qty + b.quarantined_valued_qty) as valued_qty,
  (b.sellable_unvalued_qty + b.quarantined_unvalued_qty) as unvalued_qty,
  b.carrying_value,
  case
    when (b.sellable_valued_qty + b.quarantined_valued_qty) > 0
    then b.carrying_value / (b.sellable_valued_qty + b.quarantined_valued_qty)
    else null
  end as weighted_average_cost,
  b.revision,
  b.updated_at
from public.inventory_balances b;

alter table public.inventory_opening_sessions enable row level security;
alter table public.inventory_balances enable row level security;
alter table public.inventory_movements enable row level security;

create policy inventory_opening_sessions_member_read
  on public.inventory_opening_sessions for select to authenticated
  using (private.has_business_capability(business_id, 'inventory.read'));

create policy inventory_balances_member_read
  on public.inventory_balances for select to authenticated
  using (private.has_business_capability(business_id, 'inventory.read'));

create policy inventory_movements_member_read
  on public.inventory_movements for select to authenticated
  using (private.has_business_capability(business_id, 'inventory.read'));

revoke all on public.inventory_opening_sessions, public.inventory_balances, public.inventory_movements from public, anon, authenticated;
grant select on public.inventory_opening_sessions, public.inventory_balances, public.inventory_movements to authenticated;
grant select on public.inventory_balance_summary to authenticated;

create or replace function private.reject_inventory_movement_mutation()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'Inventory movements are immutable; post a correcting movement instead'
    using errcode = '55000';
end;
$fn$;

revoke all on function private.reject_inventory_movement_mutation() from public, anon, authenticated;
create trigger inventory_movements_immutable
before update or delete on public.inventory_movements
for each row execute function private.reject_inventory_movement_mutation();

create or replace function public.post_inventory_opening_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_location_id uuid,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  prior public.inventory_opening_sessions%rowtype;
  business_active boolean;
  location_ok boolean;
  default_count integer;
  line jsonb;
  product_row public.products%rowtype;
  qty numeric(30,12);
  unit_cost numeric(30,12);
  value_delta numeric(30,8);
  line_count integer;
  opening_id uuid;
  result_payload jsonb;
  movement_ids jsonb := '[]'::jsonb;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_operation_id is null or p_business_id is null or p_location_id is null then
    raise exception 'Operation, business and location IDs are required' using errcode = '22023';
  end if;
  if not private.has_business_capability(p_business_id, 'inventory.opening.post') then
    raise exception 'You do not have permission to post opening inventory for this business'
      using errcode = '42501';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 1
     or jsonb_array_length(p_lines) > 500 then
    raise exception 'Opening inventory must contain between 1 and 500 product lines'
      using errcode = '22023';
  end if;

  select * into prior
    from public.inventory_opening_sessions s
   where s.actor_user_id = actor and s.operation_id = p_operation_id;
  if found then
    if prior.business_id <> p_business_id
       or prior.location_id <> p_location_id
       or prior.request_payload <> jsonb_build_object(
         'business_id', p_business_id,
         'location_id', p_location_id,
         'lines', p_lines
       ) then
      raise exception 'Opening inventory operation ID was reused with a different payload'
        using errcode = '23505';
    end if;
    return prior.result;
  end if;

  -- Serialize opening attempts and all future location-level inventory initialisation.
  select b.is_active into business_active
    from public.businesses b
   where b.id = p_business_id
   for update;
  if not found or not business_active then
    raise exception 'Business is unavailable or inactive' using errcode = '23503';
  end if;

  select count(*) into default_count
    from public.business_locations l
   where l.business_id = p_business_id and l.is_active and l.is_default;
  select exists (
    select 1 from public.business_locations l
     where l.business_id = p_business_id
       and l.id = p_location_id
       and l.is_active and l.is_default
  ) into location_ok;
  if default_count <> 1 or not location_ok then
    raise exception 'Opening inventory must target the one active default location'
      using errcode = '23514';
  end if;

  if exists (
    select 1
      from jsonb_array_elements(p_lines) as item(line)
     group by item.line->>'product_id'
    having count(*) > 1
  ) then
    raise exception 'A product may appear only once in an opening inventory submission'
      using errcode = '22023';
  end if;

  line_count := jsonb_array_length(p_lines);
  insert into public.inventory_opening_sessions(
    business_id, location_id, operation_id, actor_user_id,
    request_payload, line_count, result
  ) values (
    p_business_id, p_location_id, p_operation_id, actor,
    jsonb_build_object('business_id', p_business_id, 'location_id', p_location_id, 'lines', p_lines),
    line_count,
    '{}'::jsonb
  ) returning id into opening_id;

  -- Lock product rows in stable UUID order so concurrent catalogue changes cannot
  -- race opening validation, and apply every line in one database transaction.
  for line in
    select item.line
      from jsonb_array_elements(p_lines) as item(line)
     order by (item.line->>'product_id')::uuid
  loop
    if coalesce(line->>'product_id', '') = ''
       or coalesce(line->>'quantity', '') !~ '^[0-9]+([.][0-9]{1,12})?$' then
      raise exception 'Each line requires a product ID and a positive base-unit quantity'
        using errcode = '22023';
    end if;
    qty := (line->>'quantity')::numeric;
    if qty <= 0 then
      raise exception 'Opening quantities must be greater than zero' using errcode = '22023';
    end if;

    select * into product_row
      from public.products p
     where p.business_id = p_business_id
       and p.id = (line->>'product_id')::uuid
       and p.is_active
     for update;
    if not found then
      raise exception 'An opening line references a missing, inactive or foreign-business product'
        using errcode = '23503';
    end if;

    if line->'unit_cost' is null or line->'unit_cost' = 'null'::jsonb then
      if coalesce(line->>'valuation_basis', '') <> ''
         or coalesce(line->>'valuation_note', '') <> '' then
        raise exception 'Unvalued opening stock must not include valuation metadata'
          using errcode = '22023';
      end if;
      insert into public.inventory_balances(
        business_id, location_id, product_id, sellable_unvalued_qty
      ) values (p_business_id, p_location_id, product_row.id, qty)
      on conflict (business_id, location_id, product_id) do update
        set sellable_unvalued_qty = public.inventory_balances.sellable_unvalued_qty + excluded.sellable_unvalued_qty,
            revision = public.inventory_balances.revision + 1,
            updated_at = now();

      insert into public.inventory_movements(
        business_id, location_id, product_id, movement_type, operation_id, base_unit_id,
        sellable_unvalued_delta, actor_user_id
      ) values (
        p_business_id, p_location_id, product_row.id, 'opening_balance', p_operation_id,
        product_row.base_unit_id, qty, actor
      ) returning id into opening_id;
    else
      if coalesce(line->>'unit_cost', '') !~ '^[0-9]+([.][0-9]{1,12})?$' then
        raise exception 'Unit cost must be a non-negative decimal with up to 12 decimal places'
          using errcode = '22023';
      end if;
      unit_cost := (line->>'unit_cost')::numeric;
      if coalesce(line->>'valuation_basis', '') not in (
        'supplier_invoice','historical_record','owner_estimate','donation','other'
      ) then
        raise exception 'Valued opening stock requires a recognised valuation basis'
          using errcode = '22023';
      end if;
      if coalesce(line->>'valuation_note', '') = '' then
        raise exception 'Valued opening stock requires a short valuation note'
          using errcode = '22023';
      end if;
      value_delta := round(qty * unit_cost, 8);
      insert into public.inventory_balances(
        business_id, location_id, product_id, sellable_valued_qty, carrying_value
      ) values (p_business_id, p_location_id, product_row.id, qty, value_delta)
      on conflict (business_id, location_id, product_id) do update
        set sellable_valued_qty = public.inventory_balances.sellable_valued_qty + excluded.sellable_valued_qty,
            carrying_value = public.inventory_balances.carrying_value + excluded.carrying_value,
            revision = public.inventory_balances.revision + 1,
            updated_at = now();

      insert into public.inventory_movements(
        business_id, location_id, product_id, movement_type, operation_id, base_unit_id,
        sellable_valued_delta, carrying_value_delta, valuation_basis, valuation_note, actor_user_id
      ) values (
        p_business_id, p_location_id, product_row.id, 'opening_balance', p_operation_id,
        product_row.base_unit_id, qty, value_delta,
        line->>'valuation_basis', btrim(line->>'valuation_note'), actor
      ) returning id into opening_id;
    end if;
    movement_ids := movement_ids || jsonb_build_array(opening_id);
  end loop;

  result_payload := jsonb_build_object(
    'opening_id', (select s.id from public.inventory_opening_sessions s
                    where s.business_id = p_business_id and s.location_id = p_location_id),
    'business_id', p_business_id,
    'location_id', p_location_id,
    'line_count', line_count,
    'movement_ids', movement_ids,
    'posted_at', now()
  );
  update public.inventory_opening_sessions
     set result = result_payload
   where business_id = p_business_id and location_id = p_location_id;
  return result_payload;
end;
$fn$;

revoke all on function public.post_inventory_opening_idempotent(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public.post_inventory_opening_idempotent(uuid, uuid, uuid, jsonb) to authenticated;

commit;

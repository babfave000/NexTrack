-- Correct concurrent replay handling: recheck the idempotency receipt after acquiring the business lock.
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

  select * into prior from public.inventory_opening_sessions s
   where s.actor_user_id = actor and s.operation_id = p_operation_id;
  if found then
    if prior.business_id <> p_business_id or prior.location_id <> p_location_id
       or prior.request_payload <> jsonb_build_object('business_id', p_business_id, 'location_id', p_location_id, 'lines', p_lines) then
      raise exception 'Opening inventory operation ID was reused with a different payload' using errcode = '23505';
    end if;
    return prior.result;
  end if;

  select b.is_active into business_active
    from public.businesses b where b.id = p_business_id for update;
  if not found or not business_active then
    raise exception 'Business is unavailable or inactive' using errcode = '23503';
  end if;

  -- A concurrent retry may have committed while this transaction waited for the business lock.
  select * into prior from public.inventory_opening_sessions s
   where s.actor_user_id = actor and s.operation_id = p_operation_id;
  if found then
    if prior.business_id <> p_business_id or prior.location_id <> p_location_id
       or prior.request_payload <> jsonb_build_object('business_id', p_business_id, 'location_id', p_location_id, 'lines', p_lines) then
      raise exception 'Opening inventory operation ID was reused with a different payload' using errcode = '23505';
    end if;
    return prior.result;
  end if;

  select count(*) into default_count from public.business_locations l
   where l.business_id = p_business_id and l.is_active and l.is_default;
  select exists (
    select 1 from public.business_locations l where l.business_id = p_business_id
      and l.id = p_location_id and l.is_active and l.is_default
  ) into location_ok;
  if default_count <> 1 or not location_ok then
    raise exception 'Opening inventory must target the one active default location' using errcode = '23514';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_lines) as item(line)
     group by item.line->>'product_id' having count(*) > 1
  ) then
    raise exception 'A product may appear only once in an opening inventory submission' using errcode = '22023';
  end if;

  line_count := jsonb_array_length(p_lines);
  insert into public.inventory_opening_sessions(
    business_id, location_id, operation_id, actor_user_id, request_payload, line_count, result
  ) values (
    p_business_id, p_location_id, p_operation_id, actor,
    jsonb_build_object('business_id', p_business_id, 'location_id', p_location_id, 'lines', p_lines),
    line_count, '{}'::jsonb
  ) returning id into opening_id;

  for line in
    select item.line from jsonb_array_elements(p_lines) as item(line)
     order by (item.line->>'product_id')::uuid
  loop
    if coalesce(line->>'product_id', '') = ''
       or coalesce(line->>'quantity', '') !~ '^[0-9]+([.][0-9]{1,12})?$' then
      raise exception 'Each line requires a product ID and a positive base-unit quantity' using errcode = '22023';
    end if;
    qty := (line->>'quantity')::numeric;
    if qty <= 0 then
      raise exception 'Opening quantities must be greater than zero' using errcode = '22023';
    end if;

    select * into product_row from public.products p
     where p.business_id = p_business_id and p.id = (line->>'product_id')::uuid and p.is_active
     for update;
    if not found then
      raise exception 'An opening line references a missing, inactive or foreign-business product' using errcode = '23503';
    end if;

    if line->'unit_cost' is null or line->'unit_cost' = 'null'::jsonb then
      if coalesce(line->>'valuation_basis', '') <> '' or coalesce(line->>'valuation_note', '') <> '' then
        raise exception 'Unvalued opening stock must not include valuation metadata' using errcode = '22023';
      end if;
      insert into public.inventory_balances(business_id, location_id, product_id, sellable_unvalued_qty)
      values (p_business_id, p_location_id, product_row.id, qty)
      on conflict (business_id, location_id, product_id) do update
        set sellable_unvalued_qty = public.inventory_balances.sellable_unvalued_qty + excluded.sellable_unvalued_qty,
            revision = public.inventory_balances.revision + 1, updated_at = now();
      insert into public.inventory_movements(
        business_id, location_id, product_id, movement_type, operation_id, base_unit_id,
        sellable_unvalued_delta, actor_user_id
      ) values (
        p_business_id, p_location_id, product_row.id, 'opening_balance', p_operation_id,
        product_row.base_unit_id, qty, actor
      ) returning id into opening_id;
    else
      if coalesce(line->>'unit_cost', '') !~ '^[0-9]+([.][0-9]{1,12})?$' then
        raise exception 'Unit cost must be a non-negative decimal with up to 12 decimal places' using errcode = '22023';
      end if;
      unit_cost := (line->>'unit_cost')::numeric;
      if coalesce(line->>'valuation_basis', '') not in ('supplier_invoice','historical_record','owner_estimate','donation','other') then
        raise exception 'Valued opening stock requires a recognised valuation basis' using errcode = '22023';
      end if;
      if coalesce(line->>'valuation_note', '') = '' then
        raise exception 'Valued opening stock requires a short valuation note' using errcode = '22023';
      end if;
      value_delta := round(qty * unit_cost, 8);
      insert into public.inventory_balances(
        business_id, location_id, product_id, sellable_valued_qty, carrying_value
      ) values (p_business_id, p_location_id, product_row.id, qty, value_delta)
      on conflict (business_id, location_id, product_id) do update
        set sellable_valued_qty = public.inventory_balances.sellable_valued_qty + excluded.sellable_valued_qty,
            carrying_value = public.inventory_balances.carrying_value + excluded.carrying_value,
            revision = public.inventory_balances.revision + 1, updated_at = now();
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
    'opening_id', (select s.id from public.inventory_opening_sessions s where s.business_id = p_business_id and s.location_id = p_location_id),
    'business_id', p_business_id, 'location_id', p_location_id,
    'line_count', line_count, 'movement_ids', movement_ids, 'posted_at', now()
  );
  update public.inventory_opening_sessions set result = result_payload
   where business_id = p_business_id and location_id = p_location_id;
  return result_payload;
end;
$fn$;

revoke all on function public.post_inventory_opening_idempotent(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public.post_inventory_opening_idempotent(uuid, uuid, uuid, jsonb) to authenticated;

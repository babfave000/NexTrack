-- NexTrack Stage 1A: business foundation, memberships, locations, catalogue and units.
-- PostgreSQL 17 / Supabase. No inventory, sales, purchasing, payment or sync tables.

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  legal_name text,
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  is_active boolean not null default true,
  guard_version bigint not null default 0,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.business_memberships (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role text not null check (role in ('owner','staff')),
  is_active boolean not null default true,
  joined_at timestamptz not null default now(),
  unique (business_id, user_id),
  unique (business_id, id)
);
create index business_memberships_user_active_idx
  on public.business_memberships(user_id, business_id) where is_active;

create table public.capabilities (
  code text primary key,
  description text not null
);
create table public.role_capabilities (
  role text not null check (role in ('owner','staff')),
  capability_code text not null references public.capabilities(code) on delete restrict,
  primary key (role, capability_code)
);
insert into public.capabilities(code, description) values
 ('business.read','Read business profile and settings'),
 ('business.update','Update business profile and settings'),
 ('members.read','Read business membership list'),
 ('members.manage','Invite, deactivate and change staff membership'),
 ('locations.read','Read business locations'),
 ('locations.manage','Manage business locations and default designation'),
 ('catalog.read','Read product catalogue'),
 ('catalog.create','Create catalogue products and units'),
 ('catalog.update','Update catalogue products and retire units'),
 ('catalog.archive','Archive catalogue products')
on conflict do nothing;
insert into public.role_capabilities(role, capability_code)
select 'owner', code from public.capabilities
on conflict do nothing;
insert into public.role_capabilities(role, capability_code)
values
 ('staff','business.read'),
 ('staff','locations.read'),
 ('staff','catalog.read'),
 ('staff','catalog.create'),
 ('staff','catalog.update')
on conflict do nothing;

create table public.business_locations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 120),
  address text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);
create unique index business_locations_one_active_default
  on public.business_locations(business_id)
  where is_active and is_default;

-- The parent-row update serializes all location/default mutations with business
-- activation changes, including under REPEATABLE READ.
create or replace function private.bump_business_location_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as 'declare
  affected_business uuid;
begin
  if tg_op = ''INSERT'' then
    affected_business := new.business_id;
    update public.businesses
       set guard_version = guard_version + 1, updated_at = now()
     where id = affected_business;
    return new;
  elsif tg_op = ''DELETE'' then
    affected_business := old.business_id;
    update public.businesses
       set guard_version = guard_version + 1, updated_at = now()
     where id = affected_business;
    return old;
  else
    update public.businesses
       set guard_version = guard_version + 1, updated_at = now()
     where id = old.business_id;
    if new.business_id is distinct from old.business_id then
      update public.businesses
         set guard_version = guard_version + 1, updated_at = now()
       where id = new.business_id;
    end if;
    return new;
  end if;
end;
$$;
revoke all on function private.bump_business_location_guard() from public, anon, authenticated;
create trigger business_locations_guard_bump
after insert or update or delete on public.business_locations
for each row execute function private.bump_business_location_guard();

create or replace function private.assert_business_default_location()
returns trigger
language plpgsql
security definer
set search_path = ''''
as $fn$
declare
  target_id uuid;
  business_active boolean;
  defaults_count bigint;
begin
  target_id := coalesce(new.id, old.id);
  select is_active into business_active
    from public.businesses where id = target_id;
  if not found then return null; end if;
  if business_active then
    select count(*) into defaults_count
      from public.business_locations
     where business_id = target_id and is_active and is_default;
    if defaults_count <> 1 then
      raise exception ''Active business % must have exactly one active default location (found %)'',
        target_id, defaults_count using errcode = ''23514'';
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.assert_business_default_location() from public, anon, authenticated;
create constraint trigger business_requires_default_location
after insert or update of is_active on public.businesses
deferrable initially deferred
for each row execute function private.assert_business_default_location();

create or replace function private.assert_location_parent_default()
returns trigger
language plpgsql
security definer
set search_path = ''''
as $fn$
declare
  target_id uuid;
  business_active boolean;
  defaults_count bigint;
begin
  target_id := case when tg_op = ''DELETE'' then old.business_id else new.business_id end;
  select is_active into business_active from public.businesses where id = target_id;
  if coalesce(business_active, false) then
    select count(*) into defaults_count
      from public.business_locations
     where business_id = target_id and is_active and is_default;
    if defaults_count <> 1 then
      raise exception ''Active business % must have exactly one active default location (found %)'',
        target_id, defaults_count using errcode = ''23514'';
    end if;
  end if;
  if tg_op = ''UPDATE'' and old.business_id is distinct from new.business_id then
    select is_active into business_active from public.businesses where id = old.business_id;
    if coalesce(business_active, false) then
      select count(*) into defaults_count from public.business_locations
       where business_id = old.business_id and is_active and is_default;
      if defaults_count <> 1 then
        raise exception ''Active business % must have exactly one active default location (found %)'',
          old.business_id, defaults_count using errcode = ''23514'';
      end if;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.assert_location_parent_default() from public, anon, authenticated;
create constraint trigger location_requires_parent_default
after insert or update or delete on public.business_locations
deferrable initially deferred
for each row execute function private.assert_location_parent_default();

create table public.measurement_units (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  code text not null check (length(btrim(code)) between 1 and 32),
  name text not null check (length(btrim(name)) between 1 and 80),
  dimension text not null check (length(btrim(dimension)) between 1 and 40),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, code)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 180),
  description text,
  sku text,
  barcode text,
  brand text,
  category text,
  supplier_name text,
  base_unit_id uuid not null,
  low_stock_threshold numeric(20,6) not null default 0 check (low_stock_threshold >= 0),
  is_active boolean not null default true,
  revision bigint not null default 1 check (revision > 0),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  constraint products_base_unit_same_business
    foreign key (business_id, base_unit_id)
    references public.measurement_units(business_id, id) on delete restrict
);
create unique index products_business_sku_active_uq
  on public.products(business_id, lower(sku))
  where sku is not null and is_active;
create index products_business_name_idx
  on public.products(business_id, lower(name));

-- Every product is immediately anchored to its base unit. Additional purchase
-- and sales units can be attached afterwards without a split-transaction gap.
create or replace function private.attach_product_base_unit()
returns trigger
language plpgsql
security definer
set search_path = ''''
as $fn$
begin
  insert into public.product_units(
    business_id, product_id, unit_id, is_purchase_unit, is_sales_unit
  ) values (new.business_id, new.id, new.base_unit_id, true, true);
  return new;
end;';
revoke all on function private.attach_product_base_unit() from public, anon, authenticated;

create table public.product_units (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  product_id uuid not null,
  unit_id uuid not null,
  is_purchase_unit boolean not null default false,
  is_sales_unit boolean not null default false,
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, product_id, unit_id),
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict,
  foreign key (business_id, unit_id)
    references public.measurement_units(business_id, id) on delete restrict
);
create index product_units_product_idx on public.product_units(business_id, product_id);

create trigger products_attach_base_unit
after insert on public.products
for each row execute function private.attach_product_base_unit();

-- Conversion factors are append-only, versioned records. A new factor means a
-- new version; old versions are never edited or silently substituted.
create table public.unit_conversion_versions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  product_id uuid not null,
  from_product_unit_id uuid not null,
  to_product_unit_id uuid not null,
  version integer not null check (version > 0),
  factor numeric(30,12) not null check (factor > 0),
  recorded_reason text not null check (length(btrim(recorded_reason)) between 3 and 500),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, product_id, from_product_unit_id, to_product_unit_id, version),
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict,
  foreign key (business_id, from_product_unit_id)
    references public.product_units(business_id, id) on delete restrict,
  foreign key (business_id, to_product_unit_id)
    references public.product_units(business_id, id) on delete restrict,
  check (from_product_unit_id <> to_product_unit_id)
);
create index unit_conversion_lookup_idx
  on public.unit_conversion_versions(business_id, product_id, from_product_unit_id, to_product_unit_id, version desc);

create or replace function private.reject_conversion_mutation()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'Unit conversion versions are immutable; create a new version instead'
    using errcode = '55000';
end;
$$;
revoke all on function private.reject_conversion_mutation() from public, anon, authenticated;
create trigger unit_conversion_versions_immutable
before update or delete on public.unit_conversion_versions
for each row execute function private.reject_conversion_mutation();

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.touch_updated_at() from public, anon, authenticated;
create trigger businesses_touch_updated_at before update on public.businesses
for each row execute function private.touch_updated_at();
create trigger locations_touch_updated_at before update on public.business_locations
for each row execute function private.touch_updated_at();
create trigger products_touch_updated_at before update on public.products
for each row execute function private.touch_updated_at();

-- Capability helper: callers can only resolve capabilities granted to their
-- active membership; authorization is based on database membership, not JWT
-- user_metadata.
create or replace function public.has_business_capability(p_business_id uuid, p_capability text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select exists (
    select 1
      from public.business_memberships m
      join public.role_capabilities rc on rc.role = m.role
     where m.business_id = p_business_id
       and m.user_id = (select auth.uid())
       and m.is_active
       and rc.capability_code = p_capability
  );
$$;
revoke all on function public.has_business_capability(uuid, text) from public, anon;
grant execute on function public.has_business_capability(uuid, text) to authenticated;

-- One atomic onboarding operation: business + owner membership + settings +
-- first/default location. No partially-created active business can commit.
create table public.business_settings (
  business_id uuid primary key references public.businesses(id) on delete restrict,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  updated_at timestamptz not null default now()
);

create or replace function public.create_business(
  p_name text,
  p_currency_code text,
  p_default_location_name text default 'Main Location',
  p_legal_name text default null
)
returns table (business_id uuid, location_id uuid)
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  new_business_id uuid;
  new_location_id uuid;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 160 then
    raise exception 'Business name must be between 1 and 160 characters' using errcode = '22023';
  end if;
  if p_currency_code is null or p_currency_code !~ '^[A-Z]{3}$' then
    raise exception 'Currency code must be a three-letter uppercase ISO-style code' using errcode = '22023';
  end if;
  if p_default_location_name is null or length(btrim(p_default_location_name)) not between 1 and 120 then
    raise exception 'Default location name must be between 1 and 120 characters' using errcode = '22023';
  end if;

  insert into public.businesses(name, legal_name, currency_code, created_by)
  values (btrim(p_name), nullif(btrim(p_legal_name), ''), p_currency_code, actor)
  returning id into new_business_id;

  insert into public.business_memberships(business_id, user_id, role)
  values (new_business_id, actor, 'owner');

  insert into public.business_settings(business_id)
  values (new_business_id);

  insert into public.business_locations(business_id, name, is_default)
  values (new_business_id, btrim(p_default_location_name), true)
  returning id into new_location_id;

  return query select new_business_id, new_location_id;
end;
$$;
revoke all on function public.create_business(text, text, text, text) from public, anon;
grant execute on function public.create_business(text, text, text, text) to authenticated;

-- Protect membership and location mutations behind controlled server paths.
-- Stage 1A exposes read-only membership/location access; owner management RPCs
-- are deliberately deferred rather than granting direct table writes.
alter table public.businesses enable row level security;
alter table public.business_memberships enable row level security;
alter table public.capabilities enable row level security;
alter table public.role_capabilities enable row level security;
alter table public.business_locations enable row level security;
alter table public.business_settings enable row level security;
alter table public.measurement_units enable row level security;
alter table public.products enable row level security;
alter table public.product_units enable row level security;
alter table public.unit_conversion_versions enable row level security;

create policy businesses_member_select on public.businesses
for select to authenticated
using (public.has_business_capability(id, 'business.read'));
create policy memberships_member_select on public.business_memberships
for select to authenticated
using (user_id = (select auth.uid()) or public.has_business_capability(business_id, 'members.read'));
create policy capabilities_authenticated_read on public.capabilities
for select to authenticated using (true);
create policy role_capabilities_authenticated_read on public.role_capabilities
for select to authenticated using (true);
create policy locations_member_select on public.business_locations
for select to authenticated
using (public.has_business_capability(business_id, 'locations.read'));
create policy settings_member_select on public.business_settings
for select to authenticated
using (public.has_business_capability(business_id, 'business.read'));
create policy units_member_select on public.measurement_units
for select to authenticated
using (public.has_business_capability(business_id, 'catalog.read'));
create policy units_member_insert on public.measurement_units
for insert to authenticated
with check (public.has_business_capability(business_id, 'catalog.create'));
create policy units_owner_update on public.measurement_units
for update to authenticated
using (public.has_business_capability(business_id, 'catalog.update'))
with check (public.has_business_capability(business_id, 'catalog.update'));
create policy products_member_select on public.products
for select to authenticated
using (public.has_business_capability(business_id, 'catalog.read'));
create policy products_member_insert on public.products
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and public.has_business_capability(business_id, 'catalog.create')
);
create policy products_member_update on public.products
for update to authenticated
using (public.has_business_capability(business_id, 'catalog.update'))
with check (public.has_business_capability(business_id, 'catalog.update'));
create policy product_units_member_select on public.product_units
for select to authenticated
using (public.has_business_capability(business_id, 'catalog.read'));
create policy product_units_member_insert on public.product_units
for insert to authenticated
with check (public.has_business_capability(business_id, 'catalog.create'));
create policy product_units_member_update on public.product_units
for update to authenticated
using (public.has_business_capability(business_id, 'catalog.update'))
with check (public.has_business_capability(business_id, 'catalog.update'));
create policy conversions_member_select on public.unit_conversion_versions
for select to authenticated
using (public.has_business_capability(business_id, 'catalog.read'));
create policy conversions_member_insert on public.unit_conversion_versions
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and public.has_business_capability(business_id, 'catalog.create')
);

grant select on public.businesses, public.business_memberships, public.capabilities,
  public.role_capabilities, public.business_locations, public.business_settings,
  public.measurement_units, public.products, public.product_units,
  public.unit_conversion_versions to authenticated;
grant insert on public.measurement_units, public.products, public.product_units,
  public.unit_conversion_versions to authenticated;
grant update on public.measurement_units, public.products, public.product_units to authenticated;
-- No client DELETE on catalogue, no direct writes to business/membership/location/settings,
-- and no UPDATE/DELETE of immutable conversion versions.
revoke all on public.businesses, public.business_memberships, public.business_locations,
  public.business_settings from anon, authenticated;
grant select on public.businesses, public.business_memberships, public.business_locations,
  public.business_settings to authenticated;

commit;

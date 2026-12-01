-- NexTrack Stage 1A: hide internal capability resolver and add FK indexes.
begin;

create index if not exists businesses_created_by_idx
  on public.businesses(created_by);
create index if not exists product_units_business_unit_idx
  on public.product_units(business_id, unit_id);
create index if not exists products_business_base_unit_idx
  on public.products(business_id, base_unit_id);
create index if not exists products_created_by_idx
  on public.products(created_by);
create index if not exists role_capabilities_capability_idx
  on public.role_capabilities(capability_code);
create index if not exists unit_conversion_from_unit_idx
  on public.unit_conversion_versions(business_id, from_product_unit_id);
create index if not exists unit_conversion_to_unit_idx
  on public.unit_conversion_versions(business_id, to_product_unit_id);
create index if not exists unit_conversion_created_by_idx
  on public.unit_conversion_versions(created_by);

create or replace function private.has_business_capability(p_business_id uuid, p_capability text)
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
$fn$;
revoke all on function private.has_business_capability(uuid, text) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.has_business_capability(uuid, text) to authenticated;

drop policy businesses_member_select on public.businesses;
create policy businesses_member_select on public.businesses
for select to authenticated
using (private.has_business_capability(id, 'business.read'));

drop policy memberships_member_select on public.business_memberships;
create policy memberships_member_select on public.business_memberships
for select to authenticated
using (user_id = (select auth.uid()) or private.has_business_capability(business_id, 'members.read'));

drop policy locations_member_select on public.business_locations;
create policy locations_member_select on public.business_locations
for select to authenticated
using (private.has_business_capability(business_id, 'locations.read'));

drop policy settings_member_select on public.business_settings;
create policy settings_member_select on public.business_settings
for select to authenticated
using (private.has_business_capability(business_id, 'business.read'));

drop policy units_member_select on public.measurement_units;
create policy units_member_select on public.measurement_units
for select to authenticated
using (private.has_business_capability(business_id, 'catalog.read'));
drop policy units_member_insert on public.measurement_units;
create policy units_member_insert on public.measurement_units
for insert to authenticated
with check (private.has_business_capability(business_id, 'catalog.create'));
drop policy units_owner_update on public.measurement_units;
create policy units_owner_update on public.measurement_units
for update to authenticated
using (private.has_business_capability(business_id, 'catalog.update'))
with check (private.has_business_capability(business_id, 'catalog.update'));

drop policy products_member_select on public.products;
create policy products_member_select on public.products
for select to authenticated
using (private.has_business_capability(business_id, 'catalog.read'));
drop policy products_member_insert on public.products;
create policy products_member_insert on public.products
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and private.has_business_capability(business_id, 'catalog.create')
);
drop policy products_member_update on public.products;
create policy products_member_update on public.products
for update to authenticated
using (private.has_business_capability(business_id, 'catalog.update'))
with check (private.has_business_capability(business_id, 'catalog.update'));

drop policy product_units_member_select on public.product_units;
create policy product_units_member_select on public.product_units
for select to authenticated
using (private.has_business_capability(business_id, 'catalog.read'));
drop policy product_units_member_insert on public.product_units;
create policy product_units_member_insert on public.product_units
for insert to authenticated
with check (private.has_business_capability(business_id, 'catalog.create'));
drop policy product_units_member_update on public.product_units;
create policy product_units_member_update on public.product_units
for update to authenticated
using (private.has_business_capability(business_id, 'catalog.update'))
with check (private.has_business_capability(business_id, 'catalog.update'));

drop policy conversions_member_select on public.unit_conversion_versions;
create policy conversions_member_select on public.unit_conversion_versions
for select to authenticated
using (private.has_business_capability(business_id, 'catalog.read'));
drop policy conversions_member_insert on public.unit_conversion_versions;
create policy conversions_member_insert on public.unit_conversion_versions
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and private.has_business_capability(business_id, 'catalog.create')
);

drop function public.has_business_capability(uuid, text);

commit;
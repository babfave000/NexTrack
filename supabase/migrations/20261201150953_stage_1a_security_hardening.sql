-- NexTrack Stage 1A hardening: explicit least-privilege grants and catalogue guards.
begin;

-- Supabase projects may have permissive default grants on public tables.
-- Reset the entire exposed schema, then grant only the operations below.
revoke all privileges on all tables in schema public from anon, authenticated;
revoke all privileges on all sequences in schema public from anon, authenticated;

grant select on public.businesses, public.business_memberships, public.capabilities,
  public.role_capabilities, public.business_locations, public.business_settings,
  public.measurement_units, public.products, public.product_units,
  public.unit_conversion_versions to authenticated;

grant insert on public.measurement_units, public.products, public.product_units,
  public.unit_conversion_versions to authenticated;

-- Column-level update prevents changing identity, tenant ownership, authorship,
-- base unit and revision metadata from the client.
grant update (name, dimension, is_active)
  on public.measurement_units to authenticated;
grant update (name, description, sku, barcode, brand, category, supplier_name,
              low_stock_threshold, is_active)
  on public.products to authenticated;
grant update (is_purchase_unit, is_sales_unit, retired_at)
  on public.product_units to authenticated;

-- The database owns product revision increments; clients cannot forge or
-- rewind revisions. Revision checks are expanded with the sync layer later.
create or replace function private.bump_product_revision()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function private.bump_product_revision() from public, anon, authenticated;
create trigger products_bump_revision
before update on public.products
for each row execute function private.bump_product_revision();

-- A conversion can only be created from active product units belonging to an
-- active product. Retired units remain in history but cannot get new factors.
create or replace function private.validate_new_conversion_units()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  product_active boolean;
  from_active boolean;
  to_active boolean;
  from_unit_active boolean;
  to_unit_active boolean;
begin
  select p.is_active, pu_from.retired_at is null, pu_to.retired_at is null,
         u_from.is_active, u_to.is_active
    into product_active, from_active, to_active, from_unit_active, to_unit_active
    from public.products p
    join public.product_units pu_from
      on pu_from.business_id = p.business_id
     and pu_from.product_id = p.id
     and pu_from.id = new.from_product_unit_id
    join public.measurement_units u_from
      on u_from.business_id = pu_from.business_id and u_from.id = pu_from.unit_id
    join public.product_units pu_to
      on pu_to.business_id = p.business_id
     and pu_to.product_id = p.id
     and pu_to.id = new.to_product_unit_id
    join public.measurement_units u_to
      on u_to.business_id = pu_to.business_id and u_to.id = pu_to.unit_id
   where p.business_id = new.business_id
     and p.id = new.product_id;

  if not found or not coalesce(product_active, false)
     or not coalesce(from_active, false) or not coalesce(to_active, false)
     or not coalesce(from_unit_active, false) or not coalesce(to_unit_active, false) then
    raise exception 'New conversion versions require an active product and active, non-retired product units'
      using errcode = '23514';
  end if;
  return new;
end;
$fn$;
revoke all on function private.validate_new_conversion_units() from public, anon, authenticated;
create trigger unit_conversion_versions_validate_units
before insert on public.unit_conversion_versions
for each row execute function private.validate_new_conversion_units();

commit;
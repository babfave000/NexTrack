-- NexTrack Stage 1A acceptance checks.
-- Run as a database owner on the disposable NexTrack development project.
-- The test switches to the authenticated role to exercise RLS and rolls back all data.

begin;

create temporary table stage1a_test_actors (
  owner_id uuid primary key,
  outsider_id uuid not null
) on commit drop;

insert into stage1a_test_actors(owner_id, outsider_id)
values (gen_random_uuid(), gen_random_uuid());

insert into auth.users(id, aud, role, email, encrypted_password, email_confirmed_at,
                       created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select owner_id, 'authenticated', 'authenticated',
       'nextrack-stage1a-owner-' || replace(owner_id::text, '-', '') || '@example.invalid',
       '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from pg_temp.stage1a_test_actors;

insert into auth.users(id, aud, role, email, encrypted_password, email_confirmed_at,
                       created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select outsider_id, 'authenticated', 'authenticated',
       'nextrack-stage1a-outsider-' || replace(outsider_id::text, '-', '') || '@example.invalid',
       '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from pg_temp.stage1a_test_actors;

select set_config('request.jwt.claim.sub', owner_id::text, true),
       set_config('request.jwt.claims',
         jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true)
from pg_temp.stage1a_test_actors;

grant select on pg_temp.stage1a_test_actors to authenticated;
set local role authenticated;

do $test$
declare
  test_user uuid;
  outsider_user uuid;
  created_business uuid;
  created_location uuid;
  membership_count integer;
  default_count integer;
  visible_business_count integer;
  test_unit uuid;
  test_box_unit uuid;
  test_weight_unit uuid;
  test_product uuid;
  test_product_unit uuid;
  test_box_product_unit uuid;
  test_weight_product_unit uuid;
  conversion_id uuid;
  rejected boolean;
begin
  select owner_id, outsider_id into test_user, outsider_user
    from pg_temp.stage1a_test_actors;

  select cb.business_id, cb.location_id
    into created_business, created_location
    from public.create_business('Acceptance Test Business', 'NGN', 'Main Warehouse', null) cb;

  if created_business is null or created_location is null then
    raise exception 'FAIL: create_business did not return IDs';
  end if;

  select count(*) into membership_count
    from public.business_memberships
   where business_id = created_business and user_id = test_user and role = 'owner' and is_active;
  if membership_count <> 1 then
    raise exception 'FAIL: atomic onboarding did not create exactly one owner membership';
  end if;

  select count(*) into default_count
    from public.business_locations
   where business_id = created_business and id = created_location and is_active and is_default;
  if default_count <> 1 then raise exception 'FAIL: default location not created'; end if;

  if not public.has_business_capability(created_business, 'catalog.create') then
    raise exception 'FAIL: owner is missing catalogue create capability';
  end if;
  if not has_table_privilege('anon', 'public.businesses', 'select') then
    -- Expected false; this branch is intentionally unreachable.
    raise exception 'FAIL: anon unexpectedly has business SELECT';
  end if;
  if has_table_privilege('authenticated', 'public.unit_conversion_versions', 'delete') then
    raise exception 'FAIL: authenticated role unexpectedly has conversion DELETE';
  end if;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (created_business, 'EA', 'Each', 'count')
  returning id into test_unit;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (created_business, 'BOX', 'Box', 'count')
  returning id into test_box_unit;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (created_business, 'KG', 'Kilogram', 'mass')
  returning id into test_weight_unit;

  insert into public.products(business_id, name, sku, base_unit_id, created_by)
  values (created_business, 'Test product', 'TEST-001', test_unit, test_user)
  returning id into test_product;

  select id into test_product_unit
    from public.product_units
   where business_id = created_business and product_id = test_product and unit_id = test_unit;

  if test_product_unit is null then
    raise exception 'FAIL: product base unit was not attached automatically';
  end if;

  insert into public.product_units(business_id, product_id, unit_id, is_purchase_unit, is_sales_unit)
  values (created_business, test_product, test_box_unit, true, true)
  returning id into test_box_product_unit;

  insert into public.product_units(business_id, product_id, unit_id, is_purchase_unit, is_sales_unit)
  values (created_business, test_product, test_weight_unit, true, true)
  returning id into test_weight_product_unit;

  rejected := false;
  begin
    insert into public.unit_conversion_versions(
      business_id, product_id, from_product_unit_id, to_product_unit_id,
      version, factor, recorded_reason, created_by
    ) values (
      created_business, test_product, test_product_unit, test_product_unit,
      1, 1, 'invalid self conversion', test_user
    );
  exception when check_violation then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: self conversion was accepted'; end if;

  insert into public.unit_conversion_versions(
    business_id, product_id, from_product_unit_id, to_product_unit_id,
    version, factor, recorded_reason, created_by
  ) values (
    created_business, test_product, test_box_product_unit, test_product_unit,
    1, 12, 'Twelve each per box', test_user
  ) returning id into conversion_id;

  rejected := false;
  begin
    update public.unit_conversion_versions set factor = 10 where id = conversion_id;
  exception when sqlstate '55000' then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: immutable conversion version was updated'; end if;

  rejected := false;
  begin
    insert into public.unit_conversion_versions(
      business_id, product_id, from_product_unit_id, to_product_unit_id,
      version, factor, recorded_reason, created_by
    ) values (
      created_business, test_product, test_weight_product_unit, test_product_unit,
      1, 1000, 'Invalid mass to count conversion', test_user
    );
  exception when check_violation then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: cross-dimension conversion was accepted'; end if;

  update public.product_units set retired_at = now() where id = test_box_product_unit;
  rejected := false;
  begin
    insert into public.unit_conversion_versions(
      business_id, product_id, from_product_unit_id, to_product_unit_id,
      version, factor, recorded_reason, created_by
    ) values (
      created_business, test_product, test_box_product_unit, test_product_unit,
      2, 10, 'Attempt using retired unit', test_user
    );
  exception when check_violation then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: conversion using a retired unit was accepted'; end if;

  -- A second authenticated user must not see this business.
  perform set_config('request.jwt.claim.sub', outsider_user::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', outsider_user, 'role', 'authenticated')::text, true);
  select count(*) into visible_business_count from public.businesses;
  if visible_business_count <> 0 then
    raise exception 'FAIL: unrelated authenticated user can see another business';
  end if;

  -- Restore owner claim and verify the deferred exactly-one-default invariant.
  perform set_config('request.jwt.claim.sub', test_user::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', test_user, 'role', 'authenticated')::text, true);
  rejected := false;
  begin
    set constraints all immediate;
    update public.business_locations set is_default = false where id = created_location;
  exception when check_violation then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: business was allowed to have zero active default locations'; end if;

  raise notice 'PASS: onboarding, membership, RLS isolation, least privilege, base units, conversion dimensions, retired-unit rejection, immutability and default-location invariant';
end;
$test$;

rollback;

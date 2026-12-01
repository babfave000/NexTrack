-- NexTrack Stage 1A acceptance checks.
-- Run with Supabase SQL editor / psql as a database owner on a disposable test
-- project. Entire test is rolled back. It creates one temporary auth.users row.

begin;

do $$
declare
  test_user uuid := extensions.gen_random_uuid();
  created_business uuid;
  created_location uuid;
  membership_count integer;
  default_count integer;
  test_unit uuid;
  test_product uuid;
  test_product_unit uuid;
  test_box_unit uuid;
  test_box_product_unit uuid;
  conversion_id uuid;
  rejected boolean := false;
begin
  insert into auth.users(id, aud, role, email, encrypted_password, email_confirmed_at,
                         created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (test_user, 'authenticated', 'authenticated',
          'nextrack-stage1a-' || replace(test_user::text, '-', '') || '@example.invalid',
          '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);

  perform set_config('request.jwt.claim.sub', test_user::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', test_user, 'role', 'authenticated')::text, true);

  select cb.business_id, cb.location_id
    into created_business, created_location
    from public.create_business('Acceptance Test Business', 'NGN', 'Main Warehouse', null) cb;

  if created_business is null or created_location is null then
    raise exception 'FAIL: create_business did not return IDs';
  end if;

  select count(*) into membership_count
    from public.business_memberships
   where business_id = created_business and user_id = test_user and role = 'owner' and is_active;
  if membership_count <> 1 then raise exception 'FAIL: owner membership not created exactly once'; end if;

  select count(*) into default_count
    from public.business_locations
   where business_id = created_business and id = created_location and is_active and is_default;
  if default_count <> 1 then raise exception 'FAIL: default location not created'; end if;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (created_business, 'EA', 'Each', 'count')
  returning id into test_unit;

  insert into public.products(business_id, name, sku, base_unit_id, created_by)
  values (created_business, 'Test product', 'TEST-001', test_unit, test_user)
  returning id into test_product;

  -- The base unit is attached automatically when the product is created.
  select id into test_product_unit
    from public.product_units
   where business_id = created_business and product_id = test_product and unit_id = test_unit;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (created_business, 'BOX', 'Box', 'count')
  returning id into test_box_unit;

  insert into public.product_units(business_id, product_id, unit_id, is_purchase_unit, is_sales_unit)
  values (created_business, test_product, test_box_unit, true, true)
  returning id into test_box_product_unit;

  -- A conversion cannot point to itself.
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

  -- Conversion history is append-only and update/delete must be rejected.
  insert into public.unit_conversion_versions(
    business_id, product_id, from_product_unit_id, to_product_unit_id,
    version, factor, recorded_reason, created_by
  ) values (
    created_business, test_product, test_box_product_unit, test_product_unit,
    1, 12, 'Twelve each per box', test_user
  ) returning id into conversion_id;

  rejected := false;
  begin
    update public.unit_conversion_versions
       set factor = 10
     where id = conversion_id;
  exception when sqlstate '55000' then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: immutable conversion version was updated'; end if;

  -- Exactly-one-default is a deferred invariant: attempting to remove the only
  -- default must fail when constraints are forced to immediate.
  rejected := false;
  begin
    set constraints all immediate;
    update public.business_locations
       set is_default = false
     where id = created_location;
  exception when check_violation then
    rejected := true;
  end;
  if not rejected then raise exception 'FAIL: business was allowed to have zero default locations'; end if;

  raise notice 'PASS: atomic onboarding, owner membership, default location, product/base-unit creation, conversion integrity and immutability';
end;
$$;

rollback;

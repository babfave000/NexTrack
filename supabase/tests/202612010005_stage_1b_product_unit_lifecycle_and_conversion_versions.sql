-- Product-unit lifecycle and immutable conversion acceptance test.
-- Run as database owner on the disposable development project; all rows roll back.
begin;
do $setup$
declare actor uuid := gen_random_uuid();
begin
  insert into auth.users(
    id, aud, role, email, encrypted_password, email_confirmed_at,
    created_at, updated_at, raw_app_meta_data, raw_user_meta_data
  ) values (
    actor, 'authenticated', 'authenticated',
    'nextrack-product-units-' || replace(actor::text, '-', '') || '@example.invalid',
    '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
  );
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);
end;
$setup$;

set local role authenticated;
do $test$
declare
  bid uuid;
  each_unit_id uuid;
  case_unit_id uuid;
  kg_unit_id uuid;
  v_product_id uuid;
  base_product_unit_id uuid;
  case_product_unit_id uuid;
  unit_created jsonb;
  product_created jsonb;
  attached jsonb;
  conversion_one jsonb;
  conversion_replay jsonb;
  conversion_two jsonb;
  retired jsonb;
  conversion_count bigint;
  base_retire_rejected boolean := false;
  incompatible_attach_rejected boolean := false;
  retired_conversion_rejected boolean := false;
  unit_replay jsonb;
  unit_op uuid := gen_random_uuid();
  product_op uuid := gen_random_uuid();
  attach_op uuid := gen_random_uuid();
  conversion_op uuid := gen_random_uuid();
  case_unit_op uuid := gen_random_uuid();
begin
  select business_id into bid
    from public.create_business('Product Unit Lifecycle Test', 'NGN', 'Main', null);

  unit_created := public.create_measurement_unit_idempotent(
    unit_op, bid, 'EA', 'Each', 'count', '{}'::uuid[]
  );
  each_unit_id := (unit_created->>'id')::uuid;
  unit_replay := public.create_measurement_unit_idempotent(
    unit_op, bid, 'EA', 'Each', 'count', '{}'::uuid[]
  );
  if unit_created <> unit_replay then raise exception 'FAIL: measurement unit replay differs'; end if;

  unit_created := public.create_measurement_unit_idempotent(
    case_unit_op, bid, 'CASE', 'Case', 'count', '{}'::uuid[]
  );
  case_unit_id := (unit_created->>'id')::uuid;
  unit_created := public.create_measurement_unit_idempotent(
    gen_random_uuid(), bid, 'KG', 'Kilogram', 'mass', '{}'::uuid[]
  );
  kg_unit_id := (unit_created->>'id')::uuid;

  product_created := public.create_catalogue_product_idempotent(
    product_op, bid, 'Unit Test Product', each_unit_id,
    null, 'UNIT-001', null, null, null, null, 0, '{}'::uuid[]
  );
  v_product_id := (product_created->>'id')::uuid;
  select id into base_product_unit_id from public.product_units
   where business_id=bid and product_id=v_product_id and unit_id=each_unit_id;

  attached := public.attach_product_unit_idempotent(
    attach_op, bid, v_product_id, case_unit_id, true, true, array[case_unit_op]::uuid[]
  );
  case_product_unit_id := (attached->>'id')::uuid;
  if not (attached->>'is_purchase_unit')::boolean
     or not (attached->>'is_sales_unit')::boolean then
    raise exception 'FAIL: unit roles were not persisted';
  end if;

  conversion_one := public.create_unit_conversion_version_idempotent(
    conversion_op, bid, v_product_id, case_product_unit_id, base_product_unit_id,
    12, 'One case contains twelve each', '{}'::uuid[]
  );
  conversion_replay := public.create_unit_conversion_version_idempotent(
    conversion_op, bid, v_product_id, case_product_unit_id, base_product_unit_id,
    12, 'One case contains twelve each', '{}'::uuid[]
  );
  if conversion_one <> conversion_replay then raise exception 'FAIL: conversion replay differs'; end if;

  conversion_two := public.create_unit_conversion_version_idempotent(
    gen_random_uuid(), bid, v_product_id, case_product_unit_id, base_product_unit_id,
    10, 'Corrected case pack size', '{}'::uuid[]
  );
  if (conversion_one->>'version')::integer <> 1
     or (conversion_two->>'version')::integer <> 2 then
    raise exception 'FAIL: conversion versions did not advance sequentially';
  end if;

  begin
    perform public.attach_product_unit_idempotent(
      gen_random_uuid(), bid, v_product_id, kg_unit_id, true, false, '{}'::uuid[]
    );
  exception when check_violation then
    incompatible_attach_rejected := true;
  end;
  if not incompatible_attach_rejected then
    raise exception 'FAIL: incompatible-dimension unit attachment was accepted';
  end if;

  begin
    perform public.retire_product_unit_idempotent(
      gen_random_uuid(), bid, v_product_id, base_product_unit_id, '{}'::uuid[]
    );
  exception when object_not_in_prerequisite_state then
    base_retire_rejected := true;
  end;
  if not base_retire_rejected then raise exception 'FAIL: base unit retirement was accepted'; end if;

  retired := public.retire_product_unit_idempotent(
    gen_random_uuid(), bid, v_product_id, case_product_unit_id, '{}'::uuid[]
  );
  if retired->>'retired_at' is null then raise exception 'FAIL: product unit was not retired'; end if;

  begin
    perform public.create_unit_conversion_version_idempotent(
      gen_random_uuid(), bid, v_product_id, case_product_unit_id, base_product_unit_id,
      12, 'Must not use retired unit', '{}'::uuid[]
    );
  exception when foreign_key_violation then
    retired_conversion_rejected := true;
  end;
  if not retired_conversion_rejected then
    raise exception 'FAIL: new conversion using retired unit was accepted';
  end if;

  select count(*) into conversion_count from public.unit_conversion_versions
   where business_id=bid and product_id=v_product_id;
  if conversion_count <> 2 then
    raise exception 'FAIL: historical conversion versions were not preserved';
  end if;

  raise notice 'PASS: measurement unit replay, product-unit roles, dimensional checks, protected base unit, immutable sequential conversion versions and retired-unit rejection';
end;
$test$;
rollback;

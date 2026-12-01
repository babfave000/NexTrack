-- Revision-aware catalogue product update acceptance test.
-- Run as database owner on the disposable development project; all data rolls back.
begin;
do $setup$
declare actor uuid := gen_random_uuid();
begin
  insert into auth.users(
    id, aud, role, email, encrypted_password, email_confirmed_at,
    created_at, updated_at, raw_app_meta_data, raw_user_meta_data
  ) values (
    actor, 'authenticated', 'authenticated',
    'nextrack-product-update-' || replace(actor::text, '-', '') || '@example.invalid',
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
  unit_id uuid;
  product_id uuid;
  first_operation uuid := gen_random_uuid();
  replay_operation uuid := gen_random_uuid();
  stale_operation uuid := gen_random_uuid();
  created jsonb;
  updated jsonb;
  replayed jsonb;
  current_row public.products%rowtype;
  stale_rejected boolean := false;
  changed_payload_rejected boolean := false;
begin
  select business_id into bid
    from public.create_business('Product Revision Test', 'NGN', 'Main', null);
  insert into public.measurement_units(business_id, code, name, dimension)
    values (bid, 'EA', 'Each', 'count') returning id into unit_id;

  created := public.create_catalogue_product_idempotent(
    first_operation, bid, 'Revision Product', unit_id,
    'Initial description', 'REV-001', null, null, null, null, 0, '{}'::uuid[]
  );
  product_id := (created->>'id')::uuid;

  updated := public.update_catalogue_product_idempotent(
    replay_operation, bid, product_id, 1,
    'Revision Product Updated', 'Updated description', 'REV-001',
    null, 'NexTrack', 'Testing', null, 3
  );
  replayed := public.update_catalogue_product_idempotent(
    replay_operation, bid, product_id, 1,
    'Revision Product Updated', 'Updated description', 'REV-001',
    null, 'NexTrack', 'Testing', null, 3
  );
  if updated <> replayed then
    raise exception 'FAIL: update replay returned a different result';
  end if;

  select * into current_row from public.products
   where business_id = bid and id = product_id;
  if current_row.revision <> 2
     or current_row.name <> 'Revision Product Updated'
     or current_row.base_unit_id <> unit_id
     or current_row.low_stock_threshold <> 3 then
    raise exception 'FAIL: product update did not preserve revision/base-unit invariants';
  end if;

  begin
    perform public.update_catalogue_product_idempotent(
      stale_operation, bid, product_id, 1,
      'Stale overwrite', 'Should be rejected', 'REV-001',
      null, null, null, null, 0
    );
  exception when serialization_failure then
    stale_rejected := true;
  end;
  if not stale_rejected then
    raise exception 'FAIL: stale revision update was accepted';
  end if;

  begin
    perform public.update_catalogue_product_idempotent(
      replay_operation, bid, product_id, 1,
      'Different payload', 'Different payload', 'REV-001',
      null, 'NexTrack', 'Testing', null, 3
    );
  exception when invalid_parameter_value then
    changed_payload_rejected := true;
  end;
  if not changed_payload_rejected then
    raise exception 'FAIL: update operation UUID reuse with changed payload was accepted';
  end if;

  raise notice 'PASS: revision update increments once, retries replay, stale writes and changed-payload reuse are rejected';
end;
$test$;
rollback;

-- Stage 1B: catalogue operation idempotency acceptance test.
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
    'nextrack-idempotency-' || replace(actor::text, '-', '') || '@example.invalid',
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
  operation_id uuid := gen_random_uuid();
  first_result jsonb;
  replay_result jsonb;
  product_count integer;
  mismatch_rejected boolean := false;
begin
  select business_id into bid
    from public.create_business('Outbox Idempotency Test', 'NGN', 'Main', null);
  insert into public.measurement_units(business_id, code, name, dimension)
    values (bid, 'EA', 'Each', 'count') returning id into unit_id;

  first_result := public.create_catalogue_product_idempotent(
    operation_id, bid, 'Offline Queued Product', unit_id,
    'Test payload', 'OUTBOX-001', null, null, null, null, 0, '{}'::uuid[]
  );
  replay_result := public.create_catalogue_product_idempotent(
    operation_id, bid, 'Offline Queued Product', unit_id,
    'Test payload', 'OUTBOX-001', null, null, null, null, 0
  );
  if first_result <> replay_result then
    raise exception 'FAIL: idempotent replay returned a different result';
  end if;

  select count(*) into product_count from public.products
   where business_id = bid and sku = 'OUTBOX-001';
  if product_count <> 1 then
    raise exception 'FAIL: replay created % product rows instead of one', product_count;
  end if;

  begin
    perform public.create_catalogue_product_idempotent(
      operation_id, bid, 'Different Product Payload', unit_id,
      'Test payload', 'OUTBOX-001', null, null, null, null, 0
    );
  exception when invalid_parameter_value then
    mismatch_rejected := true;
  end;
  if not mismatch_rejected then
    raise exception 'FAIL: operation UUID reuse with a different payload was accepted';
  end if;
  raise notice 'PASS: retry replay is idempotent and changed-payload reuse is rejected';
end;
$test$;
rollback;

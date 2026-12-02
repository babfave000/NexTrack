-- Stage 1C inventory opening acceptance test.
-- Run against a disposable Supabase database/session. The entire test rolls back.
begin;

do $setup$
declare
  actor uuid := gen_random_uuid();
begin
  insert into auth.users(
    id,aud,role,email,encrypted_password,email_confirmed_at,
    created_at,updated_at,raw_app_meta_data,raw_user_meta_data
  ) values (
    actor,'authenticated','authenticated',
    'inventory-test-'||replace(actor::text,'-','')||'@example.invalid',
    '',now(),now(),now(),'{}'::jsonb,'{}'::jsonb
  );
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
end;
$setup$;

set local role authenticated;

do $test$
declare
  bid uuid;
  loc uuid;
  unit_id uuid;
  valued_product uuid;
  unvalued_product uuid;
  unit_result jsonb;
  product_result jsonb;
  opening_result jsonb;
  replay_result jsonb;
  op_unit uuid := gen_random_uuid();
  op_valued uuid := gen_random_uuid();
  op_unvalued uuid := gen_random_uuid();
  op_open uuid := gen_random_uuid();
  balance jsonb;
  movement_count integer;
  second_rejected boolean := false;
begin
  select business_id,location_id into bid,loc
    from public.create_business('Inventory Acceptance Test','NGN','Main',null);

  unit_result := public.create_measurement_unit_idempotent(
    op_unit,bid,'EA','Each','count','{}'::uuid[]
  );
  unit_id := (unit_result->>'id')::uuid;

  product_result := public.create_catalogue_product_idempotent(
    op_valued,bid,'Valued test product',unit_id,null,'INV-VAL-001',
    null,null,null,null,0,'{}'::uuid[]
  );
  valued_product := (product_result->>'id')::uuid;

  product_result := public.create_catalogue_product_idempotent(
    op_unvalued,bid,'Unvalued test product',unit_id,null,'INV-UNVAL-001',
    null,null,null,null,0,'{}'::uuid[]
  );
  unvalued_product := (product_result->>'id')::uuid;

  opening_result := public.post_inventory_opening_idempotent(
    op_open,bid,loc,jsonb_build_array(
      jsonb_build_object(
        'product_id',valued_product,'quantity','10','unit_cost','25.50',
        'valuation_basis','owner_estimate','valuation_note','Counted opening stock estimate'
      ),
      jsonb_build_object('product_id',unvalued_product,'quantity','4','unit_cost',null)
    )
  );

  replay_result := public.post_inventory_opening_idempotent(
    op_open,bid,loc,jsonb_build_array(
      jsonb_build_object(
        'product_id',valued_product,'quantity','10','unit_cost','25.50',
        'valuation_basis','owner_estimate','valuation_note','Counted opening stock estimate'
      ),
      jsonb_build_object('product_id',unvalued_product,'quantity','4','unit_cost',null)
    )
  );
  if opening_result <> replay_result then
    raise exception 'FAIL: replay result differs';
  end if;

  select to_jsonb(s) into balance
    from public.inventory_balance_summary s
   where s.business_id=bid and s.location_id=loc and s.product_id=valued_product;
  if (balance->>'physical_on_hand_qty')::numeric <> 10
     or (balance->>'carrying_value')::numeric <> 255
     or (balance->>'weighted_average_cost')::numeric <> 25.5 then
    raise exception 'FAIL: valued balance incorrect: %',balance;
  end if;

  select to_jsonb(s) into balance
    from public.inventory_balance_summary s
   where s.business_id=bid and s.location_id=loc and s.product_id=unvalued_product;
  if (balance->>'physical_on_hand_qty')::numeric <> 4
     or (balance->>'unvalued_qty')::numeric <> 4
     or (balance->>'valued_qty')::numeric <> 0 then
    raise exception 'FAIL: unvalued balance incorrect: %',balance;
  end if;

  select count(*) into movement_count
    from public.inventory_movements
   where business_id=bid and operation_id=op_open;
  if movement_count <> 2 then
    raise exception 'FAIL: replay duplicated inventory movements';
  end if;

  begin
    perform public.post_inventory_opening_idempotent(
      gen_random_uuid(),bid,loc,
      jsonb_build_array(jsonb_build_object(
        'product_id',valued_product,'quantity','1','unit_cost','25',
        'valuation_basis','owner_estimate','valuation_note','Second opening attempt'
      ))
    );
  exception when unique_violation then
    second_rejected := true;
  end;
  if not second_rejected then
    raise exception 'FAIL: second opening operation for the same location was accepted';
  end if;

  if has_table_privilege(current_user,'public.inventory_movements','UPDATE') then
    raise exception 'FAIL: authenticated role can update immutable inventory movements';
  end if;

  raise notice 'PASS: valued/unvalued opening, WAC, idempotent replay, single opening, and least-privilege movement protection';
end;
$test$;

rollback;

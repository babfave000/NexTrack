-- Owner-level database invariant tests. Run as database owner; all changes roll back.
begin;
do $test$
declare
  actor uuid := gen_random_uuid();
  bid uuid;
  lid uuid;
  u1 uuid;
  u2 uuid;
  pid uuid;
  pu1 uuid;
  pu2 uuid;
  cid uuid;
  rejected boolean := false;
begin
  insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
  values(actor,'authenticated','authenticated','nextrack-invariants-'||replace(actor::text,'-','')||'@example.invalid','',now(),now(),now(),'{}'::jsonb,'{}'::jsonb);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  select x.business_id,x.location_id into bid,lid
    from public.create_business('Invariant Test','NGN','Default',null) x;
  insert into public.measurement_units(business_id,code,name,dimension) values(bid,'EA','Each','count') returning id into u1;
  insert into public.measurement_units(business_id,code,name,dimension) values(bid,'BOX','Box','count') returning id into u2;
  insert into public.products(business_id,name,base_unit_id,created_by) values(bid,'Invariant product',u1,actor) returning id into pid;
  select id into pu1 from public.product_units where business_id=bid and product_id=pid and unit_id=u1;
  insert into public.product_units(business_id,product_id,unit_id) values(bid,pid,u2) returning id into pu2;
  insert into public.unit_conversion_versions(business_id,product_id,from_product_unit_id,to_product_unit_id,version,factor,recorded_reason,created_by)
  values(bid,pid,pu2,pu1,1,12,'Valid conversion',actor) returning id into cid;

  rejected := false;
  begin
    update public.unit_conversion_versions set factor=10 where id=cid;
  exception when sqlstate '55000' then rejected := true;
  end;
  if not rejected then raise exception 'FAIL: conversion history is mutable'; end if;

  rejected := false;
  begin
    set constraints all immediate;
    update public.business_locations set is_default=false where id=lid;
  exception when check_violation then rejected := true;
  end;
  if not rejected then raise exception 'FAIL: active business allowed without exactly one default location'; end if;

  raise notice 'PASS: immutable conversion trigger and exactly-one-default deferred constraint';
end;
$test$;
rollback;
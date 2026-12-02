-- Stage 1B: controlled product-unit lifecycle and immutable conversion versions.
begin;

-- These records must only be changed through authenticated, idempotent RPCs.
revoke insert, update, delete on public.product_units from public, anon, authenticated;
revoke insert, update, delete on public.unit_conversion_versions from public, anon, authenticated;

create or replace function private.assert_catalogue_operation_dependencies(
  p_operation_id uuid,
  p_business_id uuid,
  p_dependency_operation_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if pg_catalog.array_position(dependencies, null) is not null
     or p_operation_id = any(dependencies)
     or pg_catalog.cardinality(dependencies) <> (
       select pg_catalog.count(distinct dependency_id)
         from pg_catalog.unnest(dependencies) as d(dependency_id)
     ) then
    raise exception 'Dependency IDs must be unique, non-null and must not include this operation'
      using errcode = '22023';
  end if;
  if exists (
    select 1
      from pg_catalog.unnest(dependencies) as d(dependency_id)
      left join private.client_operation_receipts receipt
        on receipt.user_id = actor
       and receipt.operation_id = d.dependency_id
       and receipt.business_id = p_business_id
       and receipt.operation_type in (
         'catalogue.product.create',
         'catalogue.product.update',
         'catalogue.product_unit.attach',
         'catalogue.product_unit.retire',
         'catalogue.unit_conversion.create'
       )
     where receipt.operation_id is null
  ) then
    raise exception 'Every dependency must have an accepted catalogue receipt for this user and business'
      using errcode = '23503';
  end if;
end;
$fn$;
revoke all on function private.assert_catalogue_operation_dependencies(uuid, uuid, uuid[]) from public, anon, authenticated;

create or replace function public.attach_product_unit_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_unit_id uuid,
  p_is_purchase_unit boolean,
  p_is_sales_unit boolean,
  p_dependency_operation_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  payload jsonb;
  replay_result jsonb;
  product_row public.products%rowtype;
  base_dimension text;
  selected_dimension text;
  existing_unit public.product_units%rowtype;
  created_unit public.product_units%rowtype;
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not private.has_business_capability(p_business_id, 'catalog.update') then
    raise exception 'Catalogue update permission is required for this business' using errcode = '42501';
  end if;
  if p_product_id is null or p_unit_id is null
     or not coalesce(p_is_purchase_unit, false) and not coalesce(p_is_sales_unit, false) then
    raise exception 'Product, unit and at least one unit role are required' using errcode = '22023';
  end if;
  perform private.assert_catalogue_operation_dependencies(p_operation_id, p_business_id, dependencies);

  payload := pg_catalog.jsonb_build_object(
    'product_id', p_product_id, 'unit_id', p_unit_id,
    'is_purchase_unit', p_is_purchase_unit, 'is_sales_unit', p_is_sales_unit,
    'dependency_operation_ids', pg_catalog.to_jsonb(dependencies)
  );
  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.product_unit.attach', p_business_id, payload
  );
  if replay_result is not null then return replay_result; end if;

  select * into product_row from public.products
   where business_id = p_business_id and id = p_product_id
   for update;
  if not found or not product_row.is_active then
    raise exception 'An active product in this business is required' using errcode = 'P0002';
  end if;
  if product_row.base_unit_id = p_unit_id then
    raise exception 'The base unit is already attached and cannot be attached again' using errcode = '23505';
  end if;

  select base_unit.dimension, selected_unit.dimension
    into base_dimension, selected_dimension
    from public.measurement_units base_unit
    join public.measurement_units selected_unit
      on selected_unit.business_id = base_unit.business_id
   where base_unit.business_id = p_business_id
     and base_unit.id = product_row.base_unit_id
     and selected_unit.id = p_unit_id
     and base_unit.is_active and selected_unit.is_active;
  if not found then
    raise exception 'The selected measurement unit is missing or inactive' using errcode = '23503';
  end if;
  if base_dimension is distinct from selected_dimension then
    raise exception 'A product unit must have the same dimension as the product base unit'
      using errcode = '23514';
  end if;

  select * into existing_unit from public.product_units
   where business_id = p_business_id and product_id = p_product_id and unit_id = p_unit_id
   for update;
  if found then
    if existing_unit.retired_at is null
       and existing_unit.is_purchase_unit = p_is_purchase_unit
       and existing_unit.is_sales_unit = p_is_sales_unit then
      replay_result := pg_catalog.to_jsonb(existing_unit);
      perform private.finish_catalogue_operation(
        p_operation_id, 'catalogue.product_unit.attach', p_business_id, payload, replay_result
      );
      return replay_result;
    end if;
    raise exception 'This unit is already attached or retired; use a new unit record rather than reactivating it'
      using errcode = '23505';
  end if;

  insert into public.product_units(
    business_id, product_id, unit_id, is_purchase_unit, is_sales_unit
  ) values (
    p_business_id, p_product_id, p_unit_id, p_is_purchase_unit, p_is_sales_unit
  ) returning * into created_unit;

  replay_result := pg_catalog.to_jsonb(created_unit);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.product_unit.attach', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

create or replace function public.retire_product_unit_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_product_unit_id uuid,
  p_dependency_operation_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  payload jsonb;
  replay_result jsonb;
  product_row public.products%rowtype;
  target_unit public.product_units%rowtype;
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not private.has_business_capability(p_business_id, 'catalog.update') then
    raise exception 'Catalogue update permission is required for this business' using errcode = '42501';
  end if;
  if p_product_id is null or p_product_unit_id is null then
    raise exception 'Product and product-unit IDs are required' using errcode = '22023';
  end if;
  perform private.assert_catalogue_operation_dependencies(p_operation_id, p_business_id, dependencies);

  payload := pg_catalog.jsonb_build_object(
    'product_id', p_product_id, 'product_unit_id', p_product_unit_id,
    'dependency_operation_ids', pg_catalog.to_jsonb(dependencies)
  );
  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.product_unit.retire', p_business_id, payload
  );
  if replay_result is not null then return replay_result; end if;

  select * into product_row from public.products
   where business_id = p_business_id and id = p_product_id
   for update;
  if not found then raise exception 'Product was not found in this business' using errcode = 'P0002'; end if;
  select * into target_unit from public.product_units
   where business_id = p_business_id and product_id = p_product_id and id = p_product_unit_id
   for update;
  if not found then raise exception 'Product unit was not found' using errcode = 'P0002'; end if;
  if target_unit.unit_id = product_row.base_unit_id then
    raise exception 'A product base unit cannot be retired' using errcode = '55000';
  end if;
  if target_unit.retired_at is null then
    update public.product_units set retired_at = pg_catalog.now()
     where business_id = p_business_id and id = p_product_unit_id
     returning * into target_unit;
  end if;

  replay_result := pg_catalog.to_jsonb(target_unit);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.product_unit.retire', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

create or replace function public.create_unit_conversion_version_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_from_product_unit_id uuid,
  p_to_product_unit_id uuid,
  p_factor numeric,
  p_recorded_reason text,
  p_dependency_operation_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  payload jsonb;
  replay_result jsonb;
  product_row public.products%rowtype;
  from_row public.product_units%rowtype;
  to_row public.product_units%rowtype;
  from_dimension text;
  to_dimension text;
  next_version integer;
  created_conversion public.unit_conversion_versions%rowtype;
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not private.has_business_capability(p_business_id, 'catalog.update') then
    raise exception 'Catalogue update permission is required for this business' using errcode = '42501';
  end if;
  if p_product_id is null or p_from_product_unit_id is null or p_to_product_unit_id is null
     or p_from_product_unit_id = p_to_product_unit_id then
    raise exception 'Two different product units are required for a conversion' using errcode = '22023';
  end if;
  if p_factor is null or p_factor <= 0 then
    raise exception 'Conversion factor must be greater than zero' using errcode = '22023';
  end if;
  if p_recorded_reason is null or pg_catalog.length(pg_catalog.btrim(p_recorded_reason)) not between 3 and 500 then
    raise exception 'A conversion reason between 3 and 500 characters is required' using errcode = '22023';
  end if;
  perform private.assert_catalogue_operation_dependencies(p_operation_id, p_business_id, dependencies);

  payload := pg_catalog.jsonb_build_object(
    'product_id', p_product_id,
    'from_product_unit_id', p_from_product_unit_id,
    'to_product_unit_id', p_to_product_unit_id,
    'factor', p_factor,
    'recorded_reason', pg_catalog.btrim(p_recorded_reason),
    'dependency_operation_ids', pg_catalog.to_jsonb(dependencies)
  );
  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.unit_conversion.create', p_business_id, payload
  );
  if replay_result is not null then return replay_result; end if;

  select * into product_row from public.products
   where business_id = p_business_id and id = p_product_id
   for update;
  if not found or not product_row.is_active then
    raise exception 'An active product in this business is required' using errcode = 'P0002';
  end if;

  select pu.* into from_row
    from public.product_units pu
    join public.measurement_units mu
      on mu.business_id = pu.business_id and mu.id = pu.unit_id
   where pu.business_id = p_business_id and pu.product_id = p_product_id
     and pu.id = p_from_product_unit_id and pu.retired_at is null and mu.is_active
   for update of pu;
  if not found then raise exception 'The source product unit is missing, inactive or retired' using errcode = '23503'; end if;
  select dimension into from_dimension from public.measurement_units
   where business_id = p_business_id and id = from_row.unit_id;

  select pu.* into to_row
    from public.product_units pu
    join public.measurement_units mu
      on mu.business_id = pu.business_id and mu.id = pu.unit_id
   where pu.business_id = p_business_id and pu.product_id = p_product_id
     and pu.id = p_to_product_unit_id and pu.retired_at is null and mu.is_active
   for update of pu;
  if not found then raise exception 'The destination product unit is missing, inactive or retired' using errcode = '23503'; end if;
  select dimension into to_dimension from public.measurement_units
   where business_id = p_business_id and id = to_row.unit_id;

  if from_dimension is distinct from to_dimension then
    raise exception 'Unit conversions must use units with the same measurement dimension'
      using errcode = '23514';
  end if;

  select coalesce(max(version), 0) + 1 into next_version
    from public.unit_conversion_versions
   where business_id = p_business_id and product_id = p_product_id
     and from_product_unit_id = p_from_product_unit_id
     and to_product_unit_id = p_to_product_unit_id;

  insert into public.unit_conversion_versions(
    business_id, product_id, from_product_unit_id, to_product_unit_id,
    version, factor, recorded_reason, created_by
  ) values (
    p_business_id, p_product_id, p_from_product_unit_id, p_to_product_unit_id,
    next_version, p_factor, pg_catalog.btrim(p_recorded_reason), actor
  ) returning * into created_conversion;

  replay_result := pg_catalog.to_jsonb(created_conversion);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.unit_conversion.create', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

revoke all on function public.attach_product_unit_idempotent(uuid, uuid, uuid, uuid, boolean, boolean, uuid[]) from public, anon;
revoke all on function public.retire_product_unit_idempotent(uuid, uuid, uuid, uuid, uuid[]) from public, anon;
revoke all on function public.create_unit_conversion_version_idempotent(uuid, uuid, uuid, uuid, uuid, numeric, text, uuid[]) from public, anon;
grant execute on function public.attach_product_unit_idempotent(uuid, uuid, uuid, uuid, boolean, boolean, uuid[]) to authenticated;
grant execute on function public.retire_product_unit_idempotent(uuid, uuid, uuid, uuid, uuid[]) to authenticated;
grant execute on function public.create_unit_conversion_version_idempotent(uuid, uuid, uuid, uuid, uuid, numeric, text, uuid[]) to authenticated;

commit;

-- Stage 1B: verify queued operation dependencies against accepted server receipts.
begin;

drop function public.create_catalogue_product_idempotent(
  uuid, uuid, text, uuid, text, text, text, text, text, text, numeric
);

create or replace function public.create_catalogue_product_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_name text,
  p_base_unit_id uuid,
  p_description text default null,
  p_sku text default null,
  p_barcode text default null,
  p_brand text default null,
  p_category text default null,
  p_supplier_name text default null,
  p_low_stock_threshold numeric default 0,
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
  created_product public.products%rowtype;
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if not private.has_business_capability(p_business_id, 'catalog.create') then
    raise exception 'Catalogue create permission is required for this business'
      using errcode = '42501';
  end if;
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 180 then
    raise exception 'Product name must be between 1 and 180 characters' using errcode = '22023';
  end if;
  if p_low_stock_threshold is null or p_low_stock_threshold < 0 then
    raise exception 'Low stock threshold must be zero or greater' using errcode = '22023';
  end if;
  if pg_catalog.array_position(dependencies, null) is not null
     or p_operation_id = any(dependencies)
     or pg_catalog.cardinality(dependencies) <> (
       select pg_catalog.count(distinct dependency_id)
       from pg_catalog.unnest(dependencies) as dependency(dependency_id)
     ) then
    raise exception 'Dependency IDs must be unique, non-null and must not include this operation'
      using errcode = '22023';
  end if;

  if exists (
    select 1
      from pg_catalog.unnest(dependencies) as dependency(dependency_id)
      left join private.client_operation_receipts receipt
        on receipt.user_id = actor
       and receipt.operation_id = dependency.dependency_id
       and receipt.business_id = p_business_id
       and receipt.operation_type = 'catalogue.product.create'
     where receipt.operation_id is null
  ) then
    raise exception 'Every dependency must have an accepted receipt for this user and business'
      using errcode = '23503';
  end if;

  payload := pg_catalog.jsonb_build_object(
    'name', pg_catalog.btrim(p_name),
    'base_unit_id', p_base_unit_id,
    'description', nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
    'sku', nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
    'barcode', nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
    'brand', nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
    'category', nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
    'supplier_name', nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
    'low_stock_threshold', p_low_stock_threshold,
    'dependency_operation_ids', pg_catalog.to_jsonb(dependencies)
  );

  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.product.create', p_business_id, payload
  );
  if replay_result is not null then
    return replay_result;
  end if;

  insert into public.products(
    business_id, name, description, sku, barcode, brand, category,
    supplier_name, base_unit_id, low_stock_threshold, created_by
  ) values (
    p_business_id,
    pg_catalog.btrim(p_name),
    nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
    p_base_unit_id,
    p_low_stock_threshold,
    actor
  )
  returning * into created_product;

  replay_result := pg_catalog.to_jsonb(created_product);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.product.create', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

revoke all on function public.create_catalogue_product_idempotent(
  uuid, uuid, text, uuid, text, text, text, text, text, text, numeric, uuid[]
) from public, anon;
grant execute on function public.create_catalogue_product_idempotent(
  uuid, uuid, text, uuid, text, text, text, text, text, text, numeric, uuid[]
) to authenticated;

commit;

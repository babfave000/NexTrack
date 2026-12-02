-- Revision-checked, idempotent catalogue product updates.
begin;

create or replace function public.update_catalogue_product_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_expected_revision bigint,
  p_name text,
  p_description text,
  p_sku text,
  p_barcode text,
  p_brand text,
  p_category text,
  p_supplier_name text,
  p_low_stock_threshold numeric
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
  current_product public.products%rowtype;
  updated_product public.products%rowtype;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if not private.has_business_capability(p_business_id, 'catalog.update') then
    raise exception 'Catalogue update permission is required for this business'
      using errcode = '42501';
  end if;
  if p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'A valid expected product revision is required' using errcode = '22023';
  end if;
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 180 then
    raise exception 'Product name must be between 1 and 180 characters' using errcode = '22023';
  end if;
  if p_low_stock_threshold is null or p_low_stock_threshold < 0 then
    raise exception 'Low stock threshold must be zero or greater' using errcode = '22023';
  end if;

  payload := pg_catalog.jsonb_build_object(
    'product_id', p_product_id,
    'expected_revision', p_expected_revision,
    'name', pg_catalog.btrim(p_name),
    'description', nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
    'sku', nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
    'barcode', nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
    'brand', nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
    'category', nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
    'supplier_name', nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
    'low_stock_threshold', p_low_stock_threshold
  );

  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.product.update', p_business_id, payload
  );
  if replay_result is not null then
    return replay_result;
  end if;

  select * into current_product
    from public.products
   where business_id = p_business_id and id = p_product_id
   for update;

  if not found then
    raise exception 'Product was not found in this business' using errcode = 'P0002';
  end if;
  if current_product.revision <> p_expected_revision then
    raise exception 'Product revision conflict: expected %, current %',
      p_expected_revision, current_product.revision
      using errcode = '40001',
            detail = pg_catalog.jsonb_build_object(
              'expected_revision', p_expected_revision,
              'current_revision', current_product.revision
            )::text;
  end if;
  if not current_product.is_active then
    raise exception 'Archived products cannot be edited' using errcode = '55000';
  end if;

  update public.products
     set name = pg_catalog.btrim(p_name),
         description = nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
         sku = nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
         barcode = nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
         brand = nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
         category = nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
         supplier_name = nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
         low_stock_threshold = p_low_stock_threshold
   where business_id = p_business_id and id = p_product_id
   returning * into updated_product;

  replay_result := pg_catalog.to_jsonb(updated_product);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.product.update', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

revoke all on function public.update_catalogue_product_idempotent(
  uuid, uuid, uuid, bigint, text, text, text, text, text, text, text, numeric
) from public, anon;
grant execute on function public.update_catalogue_product_idempotent(
  uuid, uuid, uuid, bigint, text, text, text, text, text, text, text, numeric
) to authenticated;

commit;

-- Stage 1B: durable idempotency receipts for catalogue operations.
begin;

create table private.client_operation_receipts (
  user_id uuid not null references auth.users(id) on delete restrict,
  operation_id uuid not null,
  operation_type text not null,
  business_id uuid not null references public.businesses(id) on delete restrict,
  request_payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);
alter table private.client_operation_receipts enable row level security;
revoke all on table private.client_operation_receipts from public, anon, authenticated;

create or replace function private.begin_catalogue_operation(
  p_operation_id uuid, p_operation_type text, p_business_id uuid, p_request_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  prior private.client_operation_receipts%rowtype;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_operation_id is null or p_business_id is null or p_operation_type is null or p_request_payload is null then
    raise exception 'Operation identity and payload are required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(actor::text || ':' || p_operation_id::text, 0)
  );
  select * into prior from private.client_operation_receipts
   where user_id = actor and operation_id = p_operation_id;
  if found then
    if prior.operation_type <> p_operation_type or prior.business_id <> p_business_id
       or prior.request_payload <> p_request_payload then
      raise exception 'Operation ID was already used with a different payload' using errcode = '22023';
    end if;
    return prior.result;
  end if;
  return null;
end;
$fn$;

create or replace function private.finish_catalogue_operation(
  p_operation_id uuid, p_operation_type text, p_business_id uuid,
  p_request_payload jsonb, p_result jsonb
) returns void
language plpgsql security definer set search_path = ''
as $fn$
declare actor uuid := auth.uid();
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_result is null then raise exception 'Operation result is required' using errcode = '22023'; end if;
  insert into private.client_operation_receipts(
    user_id, operation_id, operation_type, business_id, request_payload, result
  ) values (actor, p_operation_id, p_operation_type, p_business_id, p_request_payload, p_result);
end;
$fn$;

revoke all on function private.begin_catalogue_operation(uuid, text, uuid, jsonb) from public, anon;
revoke all on function private.finish_catalogue_operation(uuid, text, uuid, jsonb, jsonb) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.begin_catalogue_operation(uuid, text, uuid, jsonb) to authenticated;
grant execute on function private.finish_catalogue_operation(uuid, text, uuid, jsonb, jsonb) to authenticated;

create or replace function public.create_catalogue_product_idempotent(
  p_operation_id uuid, p_business_id uuid, p_name text, p_base_unit_id uuid,
  p_description text default null, p_sku text default null, p_barcode text default null,
  p_brand text default null, p_category text default null, p_supplier_name text default null,
  p_low_stock_threshold numeric default 0
) returns jsonb
language plpgsql security invoker set search_path = ''
as $fn$
declare
  actor uuid := auth.uid();
  payload jsonb;
  replay_result jsonb;
  created_product public.products%rowtype;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not private.has_business_capability(p_business_id, 'catalog.create') then
    raise exception 'Catalogue create permission is required for this business' using errcode = '42501';
  end if;
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 180 then
    raise exception 'Product name must be between 1 and 180 characters' using errcode = '22023';
  end if;
  if p_low_stock_threshold is null or p_low_stock_threshold < 0 then
    raise exception 'Low stock threshold must be zero or greater' using errcode = '22023';
  end if;
  payload := pg_catalog.jsonb_build_object(
    'name', pg_catalog.btrim(p_name), 'base_unit_id', p_base_unit_id,
    'description', nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
    'sku', nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
    'barcode', nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
    'brand', nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
    'category', nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
    'supplier_name', nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
    'low_stock_threshold', p_low_stock_threshold
  );
  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.product.create', p_business_id, payload
  );
  if replay_result is not null then return replay_result; end if;

  insert into public.products(
    business_id, name, description, sku, barcode, brand, category,
    supplier_name, base_unit_id, low_stock_threshold, created_by
  ) values (
    p_business_id, pg_catalog.btrim(p_name),
    nullif(pg_catalog.btrim(coalesce(p_description, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_sku, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_barcode, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_brand, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_category, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_supplier_name, '')), ''),
    p_base_unit_id, p_low_stock_threshold, actor
  ) returning * into created_product;

  replay_result := pg_catalog.to_jsonb(created_product);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.product.create', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

revoke all on function public.create_catalogue_product_idempotent(
  uuid, uuid, text, uuid, text, text, text, text, text, text, numeric
) from public, anon;
grant execute on function public.create_catalogue_product_idempotent(
  uuid, uuid, text, uuid, text, text, text, text, text, text, numeric
) to authenticated;

commit;

-- Permit queued product-unit operations to depend on accepted measurement-unit creation.
begin;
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
         'catalogue.measurement_unit.create',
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
commit;

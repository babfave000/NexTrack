-- Route all measurement-unit and product-unit mutations through audited RPCs.
begin;
revoke insert, update, delete on public.measurement_units from public, anon, authenticated;

create or replace function public.create_measurement_unit_idempotent(
  p_operation_id uuid,
  p_business_id uuid,
  p_code text,
  p_name text,
  p_dimension text,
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
  created_unit public.measurement_units%rowtype;
  dependencies uuid[] := coalesce(p_dependency_operation_ids, '{}'::uuid[]);
begin
  if actor is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not private.has_business_capability(p_business_id, 'catalog.create') then
    raise exception 'Catalogue create permission is required for this business' using errcode = '42501';
  end if;
  if p_code is null or pg_catalog.length(pg_catalog.btrim(p_code)) not between 1 and 32
     or p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 80
     or p_dimension is null or pg_catalog.length(pg_catalog.btrim(p_dimension)) not between 1 and 40 then
    raise exception 'Unit code, name and dimension are required and must be within their length limits'
      using errcode = '22023';
  end if;
  perform private.assert_catalogue_operation_dependencies(p_operation_id, p_business_id, dependencies);
  payload := pg_catalog.jsonb_build_object(
    'code', pg_catalog.upper(pg_catalog.btrim(p_code)),
    'name', pg_catalog.btrim(p_name),
    'dimension', pg_catalog.lower(pg_catalog.btrim(p_dimension)),
    'dependency_operation_ids', pg_catalog.to_jsonb(dependencies)
  );
  replay_result := private.begin_catalogue_operation(
    p_operation_id, 'catalogue.measurement_unit.create', p_business_id, payload
  );
  if replay_result is not null then return replay_result; end if;

  insert into public.measurement_units(business_id, code, name, dimension)
  values (
    p_business_id,
    pg_catalog.upper(pg_catalog.btrim(p_code)),
    pg_catalog.btrim(p_name),
    pg_catalog.lower(pg_catalog.btrim(p_dimension))
  ) returning * into created_unit;

  replay_result := pg_catalog.to_jsonb(created_unit);
  perform private.finish_catalogue_operation(
    p_operation_id, 'catalogue.measurement_unit.create', p_business_id, payload, replay_result
  );
  return replay_result;
end;
$fn$;

revoke all on function public.create_measurement_unit_idempotent(uuid, uuid, text, text, text, uuid[]) from public, anon;
grant execute on function public.create_measurement_unit_idempotent(uuid, uuid, text, text, text, uuid[]) to authenticated;

commit;

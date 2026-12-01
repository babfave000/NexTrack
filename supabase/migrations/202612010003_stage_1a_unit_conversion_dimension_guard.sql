-- NexTrack Stage 1A: enforce same-dimension unit conversions.
begin;

create or replace function private.validate_new_conversion_units()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  product_active boolean;
  from_active boolean;
  to_active boolean;
  from_unit_active boolean;
  to_unit_active boolean;
  from_dimension text;
  to_dimension text;
begin
  select p.is_active, pu_from.retired_at is null, pu_to.retired_at is null,
         u_from.is_active, u_to.is_active, u_from.dimension, u_to.dimension
    into product_active, from_active, to_active, from_unit_active, to_unit_active,
         from_dimension, to_dimension
    from public.products p
    join public.product_units pu_from
      on pu_from.business_id = p.business_id
     and pu_from.product_id = p.id
     and pu_from.id = new.from_product_unit_id
    join public.measurement_units u_from
      on u_from.business_id = pu_from.business_id and u_from.id = pu_from.unit_id
    join public.product_units pu_to
      on pu_to.business_id = p.business_id
     and pu_to.product_id = p.id
     and pu_to.id = new.to_product_unit_id
    join public.measurement_units u_to
      on u_to.business_id = pu_to.business_id and u_to.id = pu_to.unit_id
   where p.business_id = new.business_id
     and p.id = new.product_id;

  if not found or not coalesce(product_active, false)
     or not coalesce(from_active, false) or not coalesce(to_active, false)
     or not coalesce(from_unit_active, false) or not coalesce(to_unit_active, false) then
    raise exception 'New conversion versions require an active product and active, non-retired product units'
      using errcode = '23514';
  end if;
  if from_dimension is distinct from to_dimension then
    raise exception 'Unit conversions must use units with the same measurement dimension'
      using errcode = '23514';
  end if;
  return new;
end;
$fn$;

commit;
-- Owner report of 2026-12-30: "when production inputs the stock, the quantity available doesn't display".
-- Every material had been saved with no quantity: opening stock was refused until an owner set the cutover date,
-- there was no unit for a roll or a pack, and the reports left out anything with no approved stock.
--  1. Counting no longer needs the cutover date. If none is set, it becomes the day an owner approves the first list.
--  2. New units: roll, pack, cone. Each stands alone (a roll is not a number of metres).
--  3. Production can enter many quantities at once (record_stock_counts), choosing the right unit for items never used.
--  4. "Stock by location" lists every item, with what is counted but still waiting for approval.

-------------------------------------------------------------------------------
-- 1. The cutover date
-------------------------------------------------------------------------------
-- These functions are long; only one statement changes in each. A missing statement stops the migration.
do $do$
declare
  p record;
  v_def text;
  v_new text;
begin
  for p in
    select * from (values
      ('app', 'add_opening_entry',
       $q$raise exception 'An owner must set the cutover date in Settings first. Opening stock is dated at cutover.' using errcode = 'P0001';$q$,
       $q$v_cutover := (now() at time zone app.business_tz(p_business_id))::date; -- provisional: set for good when an owner approves$q$),
      ('public', 'save_opening_batch',
       $q$raise exception 'An owner must set the cutover date in Settings first. Opening balances are dated at cutover.' using errcode = 'P0001';$q$,
       $q$v_cutover := (now() at time zone app.business_tz(p_business_id))::date; -- provisional: set for good when an owner approves$q$),
      ('public', 'post_opening_batch',
       $q$raise exception 'Set the cutover date in Settings first.' using errcode = 'P0001';$q$,
       $q$v_cutover := (now() at time zone app.business_tz(v_bid))::date; update public.businesses set cutover_date = v_cutover where id = v_bid;$q$),
      ('public', 'validate_opening_lines',
       $q$'Unknown unit. Use one of: m, cm, yd, in, m2, ft2, kg, g, l, ml, pc, dozen, pair.'$q$,
       $q$'Unknown unit. Use one of: m, cm, yd, in, m2, ft2, kg, g, l, ml, pc, dozen, pair, roll, pack, cone.'$q$)
    ) as t(schema_name, fn, old_text, new_text)
  loop
    select pg_get_functiondef(f.oid) into strict v_def
      from pg_proc f join pg_namespace n on n.oid = f.pronamespace
      where n.nspname = p.schema_name and f.proname = p.fn;
    v_new := replace(v_def, p.old_text, p.new_text);
    if v_new = v_def then
      raise exception 'Expected text not found in %.%', p.schema_name, p.fn;
    end if;
    execute v_new;
  end loop;
end;
$do$;

-------------------------------------------------------------------------------
-- 2. Units
-------------------------------------------------------------------------------
alter table public.units drop constraint units_dimension_check;
alter table public.units add constraint units_dimension_check
  check (dimension in ('length', 'area', 'mass', 'volume', 'count', 'pair', 'roll', 'pack', 'cone'));
insert into public.units (code, name, dimension, to_base) values
  ('roll', 'roll', 'roll', 1), ('pack', 'pack', 'pack', 1), ('cone', 'cone', 'cone', 1);

-------------------------------------------------------------------------------
-- 3. Entering quantities for many materials
-------------------------------------------------------------------------------
-- Has anything been recorded in this item's unit? While nothing has, the unit may still be corrected.
create or replace function app.stock_item_used(p_item uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stock_movements where stock_item_id = p_item)
    or exists (select 1 from public.opening_batch_lines l join public.opening_batches b on b.id = l.batch_id
               where l.stock_item_id = p_item and b.status in ('entering', 'draft'))
    or exists (select 1 from public.adjustment_lines where stock_item_id = p_item)
    or exists (select 1 from public.purchase_order_lines where stock_item_id = p_item)
    or exists (select 1 from public.goods_receipt_lines where stock_item_id = p_item)
    or exists (select 1 from public.bom_lines where stock_item_id = p_item)
    or exists (select 1 from public.job_materials where stock_item_id = p_item)
    or exists (select 1 from public.stock_reservations where stock_item_id = p_item)
$$;
revoke all on function app.stock_item_used(uuid) from public, anon, authenticated;

-- Materials with no quantity recorded anywhere: no stock movement still standing and not on an open list.
create or replace function public.materials_to_count(p_business_id uuid)
returns table (id uuid, code text, name text, colour text, specs text, kind text, category text, base_unit text,
               has_price boolean, can_change_unit boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not app.is_production(p_business_id) then
    raise exception 'Only an owner or the production manager can count materials here.' using errcode = '42501';
  end if;
  return query
  select i.id, i.code, i.name, i.colour, i.specs, i.kind, i.category, i.base_unit,
    i.list_cost is not null, i.purchase_unit is null and not app.stock_item_used(i.id)
  from public.stock_items i
  where i.business_id = p_business_id and i.archived_at is null and i.kind in ('raw_material', 'packaging')
    -- A list that was approved and then reversed leaves the item to count again.
    and not exists (select 1 from public.stock_movements m join public.stock_documents d on d.id = m.document_id
                    where m.stock_item_id = i.id and d.reversed_by_id is null and d.reverses_id is null)
    and not exists (select 1 from public.opening_batch_lines l join public.opening_batches b on b.id = l.batch_id
                    where l.stock_item_id = i.id and b.status in ('entering', 'draft'))
  order by i.category, i.name, i.code;
end;
$$;

-- Puts many counted materials on the caller's stock list in one transaction and sends it to an owner.
-- p_lines: [{item_id, quantity, unit, price}]; price is kobo for one of `unit`, only needed when the item has none.
create or replace function public.record_stock_counts(p_business_id uuid, p_location_id uuid, p_lines jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_l jsonb;
  v_item public.stock_items;
  v_unit text;
  v_price numeric;
  v_batch uuid;
begin
  if not app.is_production(p_business_id) then
    raise exception 'Only an owner or the production manager can count materials here.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Enter at least one quantity.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_lines) > 100 then
    raise exception 'Save up to 100 items at a time.' using errcode = 'P0001';
  end if;
  -- Business row first: the single lock order.
  perform 1 from public.businesses where id = p_business_id for update;

  for v_l in select t.value from jsonb_array_elements(p_lines) with ordinality t(value, n) order by t.n loop
    select * into v_item from public.stock_items
      where id = (v_l ->> 'item_id')::uuid and business_id = p_business_id and archived_at is null
        and kind in ('raw_material', 'packaging') for update;
    if not found then
      raise exception 'One of these items is no longer in the catalogue. Refresh the page.' using errcode = 'P0001';
    end if;
    v_unit := btrim(coalesce(v_l ->> 'unit', ''));
    if not exists (select 1 from public.units where code = v_unit) then
      raise exception '%: choose the unit.', v_item.name using errcode = 'P0001';
    end if;
    -- Nothing has been recorded in the old unit yet, so the item can simply be counted in the chosen one.
    if v_unit <> v_item.base_unit and v_item.purchase_unit is null and not app.stock_item_used(v_item.id) then
      update public.stock_items set base_unit = v_unit where id = v_item.id;
      v_item.base_unit := v_unit;
    end if;
    if (select dimension from public.units where code = v_unit) <> (select dimension from public.units where code = v_item.base_unit) then
      raise exception '% is counted in %, which can''t be changed to % now.', v_item.name, v_item.base_unit, v_unit using errcode = 'P0001';
    end if;
    v_price := nullif(btrim(v_l ->> 'price'), '')::numeric;
    if v_price is not null then
      if v_price < 0 or v_price > 100000000000 then
        raise exception '%: enter the price in naira, like 1500.', v_item.name using errcode = 'P0001';
      end if;
      update public.stock_items set list_cost = round(v_price / app.convert_qty(1, v_unit, v_item.base_unit), 6) where id = v_item.id;
    elsif v_item.list_cost is null then
      raise exception '% has no price yet. Enter what one % costs.', v_item.name, v_unit using errcode = 'P0001';
    else
      v_price := v_item.list_cost * app.convert_qty(1, v_unit, v_item.base_unit);
    end if;
    begin
      v_batch := public.add_opening_entry(p_business_id, jsonb_build_object(
        'item_id', v_item.id, 'location_id', p_location_id, 'quantity', v_l ->> 'quantity', 'unit', v_unit, 'unit_cost', v_price::text));
    exception when sqlstate 'P0001' then
      raise exception '%: %', v_item.name, sqlerrm using errcode = 'P0001';
    end;
  end loop;
  perform public.submit_opening_batch(v_batch);
  return v_batch;
end;
$$;
revoke all on function public.materials_to_count(uuid), public.record_stock_counts(uuid, uuid, jsonb) from public, anon;
grant execute on function public.materials_to_count(uuid), public.record_stock_counts(uuid, uuid, jsonb) to authenticated;
comment on function public.materials_to_count is 'Intentional SECURITY DEFINER: production check; says whether an item has a price, never the price.';
comment on function public.record_stock_counts is 'Intentional SECURITY DEFINER: production check; puts counts on the caller''s own list for an owner to approve.';

-------------------------------------------------------------------------------
-- 4. Stock by location: every item, and what is waiting for approval
-------------------------------------------------------------------------------
drop function public.report_stock_by_location(uuid);
create function public.report_stock_by_location(p_business_id uuid)
returns table (kind text, code text, item text, location text, on_hand numeric, waiting numeric, unit text, value numeric)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_costs boolean := app.can_view_costs(p_business_id);
  v_prod boolean := app.is_production(p_business_id);
begin
  perform app.require_office(p_business_id) where not v_prod;
  return query
  with cells as (
    select b.stock_item_id, b.location_id, b.on_hand as have, 0::numeric as wait
    from public.stock_balances b where b.business_id = p_business_id
    union all
    select l.stock_item_id, l.location_id, 0, l.qty_base
    from public.opening_batch_lines l join public.opening_batches o on o.id = l.batch_id
    where l.business_id = p_business_id and o.status in ('entering', 'draft') and l.stock_item_id is not null
  ), listed as (
    select i.kind as k, i.code as c, i.name as n, coalesce(loc.name, '') as place,
      coalesce(sum(x.have), 0) as have, coalesce(sum(x.wait), 0) as wait, i.base_unit as u,
      case when v_costs then round(coalesce(sum(x.have), 0) * i.avg_cost) end as val
    from public.stock_items i
    left join cells x on x.stock_item_id = i.id
    left join public.locations loc on loc.id = x.location_id
    where i.business_id = p_business_id and (v_prod or i.kind = 'finished_good')
      -- Items with nothing anywhere are listed too, except archived ones and one-off customer pieces.
      and (x.stock_item_id is not null or (i.archived_at is null and i.order_item_id is null))
    group by i.id, loc.id, loc.name
    union all
    -- New items that exist only on a list so far.
    select l.new_item ->> 'kind', l.new_item ->> 'code', l.new_item ->> 'name', loc.name, 0, l.qty_base, l.new_item ->> 'base_unit', null
    from public.opening_batch_lines l join public.opening_batches o on o.id = l.batch_id join public.locations loc on loc.id = l.location_id
    where v_prod and l.business_id = p_business_id and o.status in ('entering', 'draft') and l.stock_item_id is null
  )
  select k, c, n, place, have, wait, u, val from listed order by k, n, c, place;
end;
$$;
revoke all on function public.report_stock_by_location(uuid) from public, anon;
grant execute on function public.report_stock_by_location(uuid) to authenticated;
comment on function public.report_stock_by_location is 'Intentional SECURITY DEFINER: production or office check; the front office sees finished goods only, values need cost permission.';

-------------------------------------------------------------------------------
-- 5. A product is saved whole or not at all
-------------------------------------------------------------------------------
-- It used to be three separate saves; when two sizes got the same code, an empty product was left behind each time.
-- SECURITY INVOKER on purpose: the same row policies as before decide who may add products.
create function public.create_product(
  p_business_id uuid, p_name text, p_category public.product_category, p_description text, p_item_type public.item_type,
  p_variants jsonb, p_price_minor bigint, p_cost_minor bigint
)
returns uuid
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  if jsonb_typeof(p_variants) is distinct from 'array' or jsonb_array_length(p_variants) not between 1 and 200 then
    raise exception 'A product needs between 1 and 200 variants.' using errcode = 'P0001';
  end if;
  insert into public.products (business_id, name, category, description, base_price_minor, default_item_type)
  values (p_business_id, p_name, p_category, p_description, 0, p_item_type) returning id into v_id;
  insert into public.product_variants (business_id, product_id, size, colour, length, sku)
  select p_business_id, v_id, x.size, x.colour, x.length, x.sku
  from jsonb_to_recordset(p_variants) as x(size text, colour text, length text, sku text);
  perform public.set_new_product_prices(v_id, p_price_minor, p_cost_minor);
  return v_id;
end;
$$;
revoke all on function public.create_product(uuid, text, public.product_category, text, public.item_type, jsonb, bigint, bigint) from public, anon;
grant execute on function public.create_product(uuid, text, public.product_category, text, public.item_type, jsonb, bigint, bigint) to authenticated;

-- Custom pieces (stock_items with order_item_id: one piece made for one customer's order) are not stock for sale.
-- They come only from production for their order, so they can't be counted onto an opening stock list.
create or replace function public.add_opening_entry(p_business_id uuid, p_line jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.stock_items;
  v_price bigint;
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only an owner, the production manager or the front office can prepare opening stock.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_line) is distinct from 'object' then
    raise exception 'Fill in the item.' using errcode = 'P0001';
  end if;
  if coalesce(btrim(p_line ->> 'unit_cost'), '') = '' then
    raise exception 'Enter what one unit cost the business.' using errcode = 'P0001';
  end if;
  if nullif(btrim(p_line ->> 'item_id'), '') is not null then
    select * into v_item from public.stock_items
      where id = (p_line ->> 'item_id')::uuid and business_id = p_business_id;
  elsif nullif(btrim(p_line ->> 'code'), '') is not null then
    select * into v_item from public.stock_items
      where business_id = p_business_id and lower(code) = lower(btrim(p_line ->> 'code'));
  end if;
  if v_item.order_item_id is not null then
    raise exception '% was made for a customer''s order, so it isn''t counted as stock.', v_item.name using errcode = 'P0001';
  end if;
  if v_item.kind = 'finished_good' and v_item.variant_id is not null and app.stock_item_selling_price(v_item.id) is null then
    v_price := nullif(btrim(p_line ->> 'selling_price'), '')::bigint;
    if v_price is null or v_price <= 0 then
      raise exception '% has no selling price yet. Enter what it sells for.', v_item.name using errcode = 'P0001';
    end if;
    if v_price > 100000000000 then
      raise exception 'Enter the selling price in naira, like 45000.' using errcode = 'P0001';
    end if;
    -- First price only: the product had none, so this doesn't override an owner's price.
    update public.product_variants set price_minor = v_price where id = v_item.variant_id;
  end if;
  return app.add_opening_entry(p_business_id, p_line - 'selling_price');
end;
$$;

-- The spreadsheet import (validate_opening_lines, last defined in 0040) refuses them too.
create or replace function public.validate_opening_lines(p_business_id uuid, p_lines jsonb)
returns table (line integer, ok boolean, message text, stock_item_id uuid, creates_item boolean,
               qty_base numeric, cost_base numeric, base_unit text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  l jsonb;
  v_line integer;
  v_item public.stock_items;
  v_code text;
  v_unit text;
  v_base text;
  v_qty numeric;
  v_cost numeric;
  v_cost_bad boolean;
  v_loc uuid;
  v_key text;
  v_seen text[] := '{}';
  v_new_defs jsonb := '{}'::jsonb;
  v_def text;
  v_msg text;
  v_qty_base numeric;
  v_kind text;
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only an owner, the production manager or the front office can prepare opening stock.' using errcode = '42501';
  end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    v_line := coalesce((l ->> 'line')::integer, 0);
    v_msg := null; v_item := null; v_qty_base := null; v_cost := null; v_cost_bad := false; v_qty := null;
    v_unit := nullif(btrim(l ->> 'unit'), '');
    v_code := nullif(btrim(l ->> 'code'), '');
    v_loc := nullif(l ->> 'location_id', '')::uuid;
    begin
      v_qty := (l ->> 'quantity')::numeric;
    exception when others then
      v_qty := null;
    end;
    begin
      v_cost := nullif(btrim(l ->> 'unit_cost'), '')::numeric; -- blank = cost unknown
    exception when others then
      v_cost_bad := true;
    end;

    if nullif(l ->> 'item_id', '') is not null then
      select * into v_item from public.stock_items
        where id = (l ->> 'item_id')::uuid and business_id = p_business_id and archived_at is null;
    elsif v_code is not null then
      select * into v_item from public.stock_items
        where business_id = p_business_id and lower(code) = lower(v_code) and archived_at is null;
    end if;
    v_base := coalesce(v_item.base_unit, nullif(btrim(l ->> 'base_unit'), ''));
    v_kind := coalesce(v_item.kind, nullif(lower(btrim(l ->> 'kind')), ''), 'raw_material');

    if nullif(l ->> 'item_id', '') is not null and v_item.id is null then
      v_msg := 'That item isn''t in the catalogue (or is archived).';
    elsif not app.can_count_kind(p_business_id, v_kind) then
      v_msg := case when v_kind = 'finished_good'
        then 'Finished goods are counted by the front office or an owner.'
        else 'Raw materials and packaging are counted by the production manager or an owner.' end;
    elsif v_qty is null or v_qty <= 0 then
      v_msg := 'Quantity must be a number greater than zero.';
    elsif v_cost_bad or v_cost < 0 then
      v_msg := 'Unit cost must be a number of zero or more, or left blank if unknown.';
    elsif v_loc is null or not exists (select 1 from public.locations where id = v_loc and business_id = p_business_id and archived_at is null) then
      v_msg := 'Unknown location.';
    elsif v_item.order_item_id is not null then
      v_msg := v_item.name || ' was made for a customer''s order, so it isn''t counted as stock.';
    elsif v_item.id is null and v_code is null then
      v_msg := 'Each line needs an item code.';
    elsif v_item.id is null and (coalesce(btrim(l ->> 'name'), '') = '' or coalesce(l ->> 'kind', '') not in ('raw_material', 'packaging')) then
      v_msg := 'Code ' || v_code || ' is not in the catalogue. To create it, give a name and a kind (raw_material or packaging). Finished goods must be added as products first.';
    elsif v_base is null or not exists (select 1 from public.units where code = v_base) then
      v_msg := 'Unknown base unit for this item.';
    elsif v_unit is null or not exists (select 1 from public.units where code = v_unit) then
      v_msg := 'Unknown unit. Use one of: m, cm, yd, in, m2, ft2, kg, g, l, ml, pc, dozen, pair.';
    elsif (select dimension from public.units where code = v_unit) <> (select dimension from public.units where code = v_base) then
      v_msg := 'Unit ' || v_unit || ' cannot be converted to this item''s unit (' || v_base || ').';
    else
      v_qty_base := round(app.convert_qty(v_qty, v_unit, v_base), 4);
      v_key := coalesce(v_item.id::text, lower(v_code)) || '@' || v_loc::text;
      if v_item.id is null then
        v_def := lower(coalesce(l ->> 'kind', '')) || '|' || v_base;
      end if;
      if v_qty_base <= 0 then
        v_msg := 'Quantity is too small to record in ' || v_base || '.';
      elsif v_key = any (v_seen) then
        v_msg := 'Duplicate: this item and location appear more than once in the list.';
      elsif v_item.id is null and v_new_defs ? lower(v_code) and v_new_defs ->> lower(v_code) <> v_def then
        v_msg := 'New item ' || v_code || ' is defined twice with a different kind or base unit.';
      elsif v_item.id is not null and exists (
        select 1 from public.stock_movements m
        join public.stock_documents d on d.id = m.document_id
        where m.business_id = p_business_id and m.stock_item_id = v_item.id and m.location_id = v_loc
          and d.doc_type = 'opening_balance' and d.reversed_by_id is null
      ) then
        v_msg := 'Already has an opening balance at this location. Reverse that batch first to re-import.';
      end if;
      v_seen := v_seen || v_key;
      if v_item.id is null and not v_new_defs ? lower(v_code) then
        v_new_defs := v_new_defs || jsonb_build_object(lower(v_code), v_def);
      end if;
    end if;

    line := v_line;
    ok := v_msg is null;
    message := coalesce(v_msg,
      case when v_item.id is null then 'New item will be created.' else 'OK' end
      || case when v_cost is null then ' Cost unknown: the value of this stock will be incomplete.' else '' end);
    stock_item_id := v_item.id;
    creates_item := v_item.id is null and v_msg is null;
    qty_base := v_qty_base;
    cost_base := case when v_qty_base > 0 and v_cost is not null then round(v_cost * v_qty / v_qty_base, 6) end;
    base_unit := v_base;
    return next;
  end loop;
end;
$$;

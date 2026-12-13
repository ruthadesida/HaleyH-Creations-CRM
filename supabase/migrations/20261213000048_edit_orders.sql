-- 2026-12-13 (owner request): orders can be edited after they are entered, confirmed or not, until anything has
-- gone out. Before this, a confirmed order's items, discount and delivery fee were fixed (cancel and re-enter).
--
-- public.edit_order changes the order details and its items in one transaction. On a confirmed order it keeps
-- stock and production in step with the edit:
--   * fewer items: reserved stock above the new quantity is released; an unstarted production job is reduced or
--     cancelled; work already done is never thrown away (removing an item a maker has started is refused);
--   * more items or a new item: stock is reserved if it's in, and production gets (or grows) a job for the rest;
--   * a removed item: its reservation is released and its unstarted job cancelled (unlinked from the order).
-- The product of an existing item can't be swapped (remove it and add the new one). The customer stays the same.
-- Edits are audited by the existing triggers on orders and order_items.

-- The two guards that freeze a confirmed order's items and price step aside for edit_order only.
create or replace function app.guard_order_money()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.confirmed_at is not null and (new.discount_minor <> old.discount_minor or new.delivery_fee_minor <> old.delivery_fee_minor)
     and coalesce(current_setting('app.editing_order', true), '') <> old.id::text then
    raise exception 'This order is confirmed, so its price is fixed. Use Edit order to change it.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function app.guard_order_items()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  o record;
begin
  select id, status, fulfilment_stage, confirmed_at into o from public.orders where id = coalesce(new.order_id, old.order_id);
  if o.status = 'cancelled' then
    raise exception 'This order is cancelled and its items cannot be changed.' using errcode = 'P0001';
  end if;
  if tg_op <> 'UPDATE' or new.quantity <> old.quantity or new.unit_price_minor <> old.unit_price_minor
     or new.variant_id is distinct from old.variant_id or new.item_type <> old.item_type then
    if o.fulfilment_stage >= 'dispatched' then
      raise exception 'Items cannot be changed after the order is dispatched.' using errcode = 'P0001';
    end if;
    if o.confirmed_at is not null and coalesce(current_setting('app.editing_order', true), '') <> o.id::text then
      raise exception 'This order is confirmed. Use Edit order to change its items (stock and production are updated with it).' using errcode = 'P0001';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

-------------------------------------------------------------------------------
-- Keep one confirmed line's reservation and production job in step with its quantity.
-------------------------------------------------------------------------------
create or replace function app.resync_order_line(p_item uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.order_items;
  o public.orders;
  j public.production_jobs;
  r public.stock_reservations;
  v_res numeric;
  v_excess numeric;
  v_make numeric;
  v_done numeric;
  v_new numeric;
begin
  select * into i from public.order_items where id = p_item;
  select * into o from public.orders where id = i.order_id;
  if i.variant_id is null and i.item_type <> 'made_to_order' then
    return; -- a typed-in ready-made line isn't stock-tracked
  end if;

  -- Reserved for this line: release anything above the new quantity (newest first).
  select coalesce(sum(qty_base), 0) into v_res from public.stock_reservations
    where source_type = 'sales_order' and source_id = p_item and status = 'active';
  v_excess := v_res - (i.quantity - i.dispatched_quantity);
  if v_excess > 0 then
    for r in select * from public.stock_reservations where source_type = 'sales_order' and source_id = p_item and status = 'active'
      order by created_at desc for update
    loop
      exit when v_excess <= 0;
      if r.qty_base <= v_excess then
        update public.stock_reservations set status = 'released', closed_at = now() where id = r.id;
        v_excess := v_excess - r.qty_base;
      else
        update public.stock_reservations set qty_base = qty_base - v_excess where id = r.id;
        v_excess := 0;
      end if;
    end loop;
    select coalesce(sum(qty_base), 0) into v_res from public.stock_reservations
      where source_type = 'sales_order' and source_id = p_item and status = 'active';
  end if;
  if i.item_type = 'ready_made' and v_res < i.quantity - i.dispatched_quantity then
    v_res := v_res + app.reserve_for_order_item(p_item, i.quantity - i.dispatched_quantity - v_res);
  end if;
  v_make := greatest(i.quantity - i.dispatched_quantity - v_res, 0);

  select * into j from public.production_jobs where order_item_id = p_item for update;
  if j.id is null then
    if v_make > 0 then
      perform app.create_order_line_job(o.id, p_item, v_make);
    end if;
    return;
  end if;
  v_done := j.qty_passed + j.qty_rejected;
  if j.status in ('completed', 'cancelled') then
    if v_make > 0 then
      raise exception 'The production job for "%" (%) is %. Add the extra as a new item instead.', i.description, j.number, j.status
        using errcode = 'P0001';
    end if;
    return;
  end if;
  v_new := v_done + v_make;
  if v_new = 0 then
    if exists (select 1 from public.job_materials where job_id = j.id and issued_qty_base > returned_qty_base) then
      raise exception 'Materials have already been issued for "%" (%). Ask production to return them first.', i.description, j.number
        using errcode = 'P0001';
    end if;
    perform app.release_job_reservations(j.id);
    update public.production_jobs set status = 'cancelled', cancelled_reason = 'Order ' || o.order_number || ' changed: no longer needed'
      where id = j.id;
  elsif v_make = 0 then
    -- Everything still needed is already made: the job is done.
    perform app.release_job_reservations(j.id);
    update public.production_jobs set planned_qty = v_new, status = 'completed', completed_at = now() where id = j.id;
  elsif v_new <> j.planned_qty then
    -- Not started yet: the recipe's materials and costs follow the new quantity.
    if j.status = 'planned' and not exists (select 1 from public.stock_reservations
         where source_type = 'production_job' and source_id = j.id and status = 'active') then
      update public.job_materials set planned_qty_base = round(planned_qty_base * v_new / j.planned_qty, 4)
        where job_id = j.id and source = 'plan' and issued_qty_base = 0;
      update public.production_jobs set labour_cost = labour_cost * v_new / j.planned_qty, other_cost = other_cost * v_new / j.planned_qty
        where id = j.id;
    end if;
    update public.production_jobs set planned_qty = v_new where id = j.id;
  end if;
end;
$$;

-------------------------------------------------------------------------------
-- Remove one line from an order (nothing dispatched).
-------------------------------------------------------------------------------
create or replace function app.remove_order_line(p_item uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.order_items;
  o public.orders;
  j public.production_jobs;
  v_piece uuid;
begin
  select * into i from public.order_items where id = p_item;
  select * into o from public.orders where id = i.order_id;
  select * into j from public.production_jobs where order_item_id = p_item for update;
  if j.id is not null then
    if j.qty_passed + j.qty_rejected > 0 then
      raise exception '"%" has already been made (%), so it can''t be removed. Cancel the order or record a return instead.', i.description, j.number
        using errcode = 'P0001';
    end if;
    if exists (select 1 from public.job_materials where job_id = j.id and issued_qty_base > returned_qty_base) then
      raise exception 'Work has started on "%" (%): materials were issued. Ask production to return them first.', i.description, j.number
        using errcode = 'P0001';
    end if;
    perform app.release_job_reservations(j.id);
  end if;
  update public.stock_reservations set status = 'released', closed_at = now()
    where source_type = 'sales_order' and source_id = p_item and status = 'active';

  select id into v_piece from public.stock_items where order_item_id = p_item;
  if j.id is not null then
    update public.production_jobs set
      status = 'cancelled',
      cancelled_reason = coalesce(cancelled_reason, 'Removed from order ' || o.order_number),
      order_item_id = null,
      finished_item_id = case when finished_item_id = v_piece then null else finished_item_id end,
      notes = concat_ws(E'\n', notes, 'Removed from order ' || o.order_number || '.')
      where id = j.id;
  end if;
  if v_piece is not null then
    if exists (select 1 from public.stock_movements where stock_item_id = v_piece)
       or exists (select 1 from public.production_jobs where finished_item_id = v_piece) then
      raise exception '"%" already has stock records, so it can''t be removed.', i.description using errcode = 'P0001';
    end if;
    delete from public.stock_items where id = v_piece;
  end if;
  delete from public.order_items where id = p_item;
end;
$$;

-------------------------------------------------------------------------------
-- Edit an order: details and items. Items: [{id?, variant_id?, description, size, colour, quantity,
-- unit_price_minor, item_type}]; an existing item keeps its id, a new one has none, a missing one is removed.
-------------------------------------------------------------------------------
create or replace function public.edit_order(
  p_order uuid,
  p_items jsonb,
  p_promised_date date default null,
  p_discount_minor bigint default 0,
  p_delivery_fee_minor bigint default 0,
  p_delivery_method public.delivery_method default null,
  p_delivery_address text default null,
  p_delivery_city text default null,
  p_delivery_state text default null,
  p_delivery_instructions text default null,
  p_internal_notes text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  x jsonb;
  i public.order_items;
  v_id uuid;
  v_variant public.product_variants;
  v_subtotal bigint := 0;
  v_qty integer;
  v_price bigint;
  v_type public.item_type;
  v_keep uuid[] := '{}';
  v_resync uuid[] := '{}';
  v_old_due date;
begin
  select * into o from public.orders where id = p_order;
  if o.id is null or not app.is_office(o.business_id) then
    raise exception 'Only an owner or the front office can edit orders.' using errcode = '42501';
  end if;
  o := app.lock_order(p_order);
  if o.status = 'cancelled' then
    raise exception 'This order is cancelled, so it can''t be edited.' using errcode = 'P0001';
  end if;
  if o.fulfilment_stage >= 'dispatched' or exists (select 1 from public.order_items where order_id = p_order and dispatched_quantity > 0) then
    raise exception 'Some items have already gone out, so the order can''t be edited. Record a return or an exchange instead.' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'An order needs at least one item.' using errcode = 'P0001';
  end if;
  if coalesce(p_discount_minor, 0) < 0 or coalesce(p_delivery_fee_minor, 0) < 0 then
    raise exception 'Discount and delivery fee can''t be negative.' using errcode = 'P0001';
  end if;

  -- Validate every line first.
  for x in select * from jsonb_array_elements(p_items) loop
    v_qty := (x ->> 'quantity')::integer;
    v_price := (x ->> 'unit_price_minor')::bigint;
    if v_qty is null or v_qty < 1 or v_qty > 10000 then
      raise exception 'Quantities are whole numbers from 1.' using errcode = 'P0001';
    end if;
    if v_price is null or v_price < 0 then
      raise exception 'Enter a price for every item.' using errcode = 'P0001';
    end if;
    if coalesce(btrim(x ->> 'description'), '') = '' then
      raise exception 'Describe every item.' using errcode = 'P0001';
    end if;
    v_subtotal := v_subtotal + v_qty * v_price;
    v_id := nullif(x ->> 'id', '')::uuid;
    if v_id is not null then
      select * into i from public.order_items where id = v_id and order_id = p_order;
      if i.id is null then
        raise exception 'An item on this form is no longer on the order. Refresh the page and try again.' using errcode = 'P0001';
      end if;
      if nullif(x ->> 'variant_id', '')::uuid is distinct from i.variant_id then
        raise exception 'To change the product of "%", remove it and add the new one.', i.description using errcode = 'P0001';
      end if;
      v_keep := v_keep || v_id;
    elsif nullif(x ->> 'variant_id', '') is not null
       and not exists (select 1 from public.product_variants where id = (x ->> 'variant_id')::uuid and business_id = o.business_id) then
      raise exception 'That product isn''t in this business.' using errcode = 'P0001';
    end if;
  end loop;
  if coalesce(p_discount_minor, 0) > v_subtotal then
    raise exception 'The discount cannot be more than the items total.' using errcode = 'P0001';
  end if;

  perform set_config('app.editing_order', p_order::text, true);

  v_old_due := o.promised_date;
  update public.orders set
    promised_date = p_promised_date, discount_minor = coalesce(p_discount_minor, 0), delivery_fee_minor = coalesce(p_delivery_fee_minor, 0),
    delivery_method = p_delivery_method, delivery_address = nullif(btrim(p_delivery_address), ''),
    delivery_city = nullif(btrim(p_delivery_city), ''), delivery_state = nullif(btrim(p_delivery_state), ''),
    delivery_instructions = nullif(btrim(p_delivery_instructions), ''), internal_notes = nullif(btrim(p_internal_notes), '')
    where id = p_order;
  -- Open jobs that were due on the old promised date follow the new one.
  if p_promised_date is distinct from v_old_due then
    update public.production_jobs set due_date = p_promised_date
      where order_item_id in (select id from public.order_items where order_id = p_order)
        and status not in ('completed', 'cancelled') and due_date is not distinct from v_old_due;
  end if;

  -- Removed lines.
  for i in select * from public.order_items where order_id = p_order and not (id = any (v_keep)) order by created_at, id loop
    perform app.remove_order_line(i.id);
  end loop;

  -- Changed and new lines.
  for x in select * from jsonb_array_elements(p_items) loop
    v_id := nullif(x ->> 'id', '')::uuid;
    v_qty := (x ->> 'quantity')::integer;
    v_price := (x ->> 'unit_price_minor')::bigint;
    v_type := coalesce(nullif(x ->> 'item_type', ''), 'ready_made')::public.item_type;
    if v_id is not null then
      select * into i from public.order_items where id = v_id;
      update public.order_items set
        description = btrim(x ->> 'description'), size = nullif(btrim(x ->> 'size'), ''), colour = nullif(btrim(x ->> 'colour'), ''),
        quantity = v_qty, unit_price_minor = v_price, item_type = v_type
        where id = v_id;
      if i.quantity <> v_qty or i.item_type <> v_type then
        v_resync := v_resync || v_id;
      end if;
    else
      v_variant := null;
      select * into v_variant from public.product_variants where id = nullif(x ->> 'variant_id', '')::uuid;
      insert into public.order_items (business_id, order_id, product_id, variant_id, description, size, colour, quantity, unit_price_minor, item_type)
      values (o.business_id, p_order, v_variant.product_id, v_variant.id, btrim(x ->> 'description'),
        nullif(btrim(x ->> 'size'), ''), nullif(btrim(x ->> 'colour'), ''), v_qty, v_price, v_type)
      returning id into v_id;
      v_resync := v_resync || v_id;
    end if;
  end loop;

  if o.confirmed_at is not null then
    perform 1 from public.stock_items where variant_id in (select variant_id from public.order_items where order_id = p_order)
      order by id for update;
    foreach v_id in array v_resync loop
      perform app.resync_order_line(v_id);
    end loop;
    perform app.refresh_order_stage(p_order);
  end if;

  perform set_config('app.editing_order', '', true);
  return 'Order updated.';
end;
$$;
comment on function public.edit_order is
  'Intentional SECURITY DEFINER: office-only check inside; nothing dispatched; keeps reservations and production jobs in step.';

revoke all on function app.resync_order_line(uuid) from public, anon, authenticated;
revoke all on function app.remove_order_line(uuid) from public, anon, authenticated;
revoke all on function public.edit_order(uuid, jsonb, date, bigint, bigint, public.delivery_method, text, text, text, text, text) from public, anon;
grant execute on function public.edit_order(uuid, jsonb, date, bigint, bigint, public.delivery_method, text, text, text, text, text) to authenticated;

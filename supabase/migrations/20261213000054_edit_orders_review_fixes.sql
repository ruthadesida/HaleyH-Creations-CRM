-- Review fixes for 0048–0053.
--   * Editing an order never strands work: a job is completed by an edit only when nothing is left in work in
--     progress; stock that arrives later is reserved only beyond what the open job is already making; an
--     allocated job is released and re-planned at the new quantity; a custom made-to-order line can't be switched
--     to ready-made while it has a job. A removed line's job is marked a stock job (as cancel_order does).
--     Duplicate lines in one edit are refused.
--   * Repair photos get the same guards as order photos (stamped who removed it; a removed photo stays removed).
--   * Material codes: numbering ignores case and is shared with materials typed in while counting stock, which
--     now get numbered codes too (public.next_material_code).
--   * Counting a product by code also needs its selling price. Pricing a job material needs it on an open job.

-------------------------------------------------------------------------------
-- Editing orders
-------------------------------------------------------------------------------
drop function if exists app.resync_order_line(uuid);

create or replace function app.resync_order_line(p_item uuid, p_old_type public.item_type)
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
  v_need numeric;
  v_res numeric;
  v_excess numeric;
  v_job_left numeric := 0;
  v_make numeric;
  v_done numeric;
  v_new numeric;
  v_issued boolean;
begin
  select * into i from public.order_items where id = p_item;
  select * into o from public.orders where id = i.order_id;
  select * into j from public.production_jobs where order_item_id = p_item for update;

  if i.variant_id is null and i.item_type <> 'made_to_order' then
    -- A typed-in ready-made line isn't stock-tracked. One that was being made can't just stop.
    if j.id is not null and j.status <> 'cancelled' then
      raise exception '"%" is being made (%). To sell it ready-made instead, remove it and add it again.', i.description, j.number
        using errcode = 'P0001';
    end if;
    return;
  end if;

  v_need := i.quantity - i.dispatched_quantity;
  if j.id is not null and j.status not in ('completed', 'cancelled') then
    v_job_left := greatest(j.planned_qty - j.qty_passed - j.qty_rejected, 0);
  end if;

  -- Reserved for this line: release anything above what is now needed (newest first).
  select coalesce(sum(qty_base), 0) into v_res from public.stock_reservations
    where source_type = 'sales_order' and source_id = p_item and status = 'active';
  v_excess := v_res - v_need;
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
  -- Ready-made: take stock only for what the open job isn't already making.
  if i.item_type = 'ready_made' and v_res + v_job_left < v_need then
    v_res := v_res + app.reserve_for_order_item(p_item, v_need - v_res - v_job_left);
  end if;
  v_make := greatest(v_need - v_res, 0);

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
  v_issued := exists (select 1 from public.job_materials where job_id = j.id and issued_qty_base > returned_qty_base);
  v_new := v_done + v_make;
  if v_new = 0 then
    if v_issued then
      raise exception 'Materials have already been issued for "%" (%). Ask production to return them first.', i.description, j.number
        using errcode = 'P0001';
    end if;
    perform app.release_job_reservations(j.id);
    update public.production_jobs set status = 'cancelled', cancelled_reason = 'Order ' || o.order_number || ' changed: no longer needed'
      where id = j.id;
  elsif v_make = 0 then
    -- Everything still needed is already made. Close the job only if nothing is left in work in progress.
    if app.job_wip_value(j.id) > 0.005 then
      raise exception 'Materials for "%" (%) are still with production. Ask them to return what is unused first.', i.description, j.number
        using errcode = 'P0001';
    end if;
    perform app.release_job_reservations(j.id);
    update public.production_jobs set planned_qty = v_new, status = 'completed', completed_at = now() where id = j.id;
  elsif v_new <> j.planned_qty then
    if j.status in ('planned', 'allocated') and not v_issued then
      -- Not started: release reserved materials and re-plan the recipe, labour and costs at the new quantity.
      perform app.release_job_reservations(j.id);
      update public.job_materials set planned_qty_base = round(planned_qty_base * v_new / j.planned_qty, 4)
        where job_id = j.id and source = 'plan' and issued_qty_base = 0;
      update public.production_jobs set status = 'planned', labour_cost = labour_cost * v_new / j.planned_qty,
        other_cost = other_cost * v_new / j.planned_qty
        where id = j.id;
    end if;
    update public.production_jobs set planned_qty = v_new where id = j.id;
  end if;
end;
$$;
revoke all on function app.resync_order_line(uuid, public.item_type) from public, anon, authenticated;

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
      status = 'cancelled', kind = 'stock',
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
  v_old_types public.item_type[] := '{}';
  v_old_due date;
  n integer;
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
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'An order needs at least one item.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'An order can have up to 100 items.' using errcode = 'P0001';
  end if;
  if coalesce(p_discount_minor, 0) < 0 or coalesce(p_delivery_fee_minor, 0) < 0 then
    raise exception 'Discount and delivery fee can''t be negative.' using errcode = 'P0001';
  end if;

  for x in select * from jsonb_array_elements(p_items) loop
    v_qty := (x ->> 'quantity')::integer;
    v_price := (x ->> 'unit_price_minor')::bigint;
    if v_qty is null or v_qty < 1 or v_qty > 10000 then
      raise exception 'Quantities are whole numbers from 1.' using errcode = 'P0001';
    end if;
    if v_price is null or v_price < 0 or v_price > 100000000000 then
      raise exception 'Enter a price for every item.' using errcode = 'P0001';
    end if;
    if coalesce(btrim(x ->> 'description'), '') = '' then
      raise exception 'Describe every item.' using errcode = 'P0001';
    end if;
    v_subtotal := v_subtotal + v_qty * v_price;
    v_id := nullif(x ->> 'id', '')::uuid;
    if v_id is not null then
      if v_id = any (v_keep) then
        raise exception 'An item appears twice on the form. Refresh the page and try again.' using errcode = 'P0001';
      end if;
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
  if p_promised_date is distinct from v_old_due then
    update public.production_jobs set due_date = p_promised_date
      where order_item_id in (select id from public.order_items where order_id = p_order)
        and status not in ('completed', 'cancelled') and due_date is not distinct from v_old_due;
  end if;

  for i in select * from public.order_items where order_id = p_order and not (id = any (v_keep)) order by created_at, id loop
    perform app.remove_order_line(i.id);
  end loop;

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
        v_old_types := v_old_types || i.item_type;
      end if;
    else
      v_variant := null;
      select * into v_variant from public.product_variants where id = nullif(x ->> 'variant_id', '')::uuid;
      insert into public.order_items (business_id, order_id, product_id, variant_id, description, size, colour, quantity, unit_price_minor, item_type)
      values (o.business_id, p_order, v_variant.product_id, v_variant.id, btrim(x ->> 'description'),
        nullif(btrim(x ->> 'size'), ''), nullif(btrim(x ->> 'colour'), ''), v_qty, v_price, v_type)
      returning id into v_id;
      v_resync := v_resync || v_id;
      v_old_types := v_old_types || v_type;
    end if;
  end loop;

  if o.confirmed_at is not null then
    perform 1 from public.stock_items where variant_id in (select variant_id from public.order_items where order_id = p_order)
      order by id for update;
    for n in 1 .. coalesce(cardinality(v_resync), 0) loop
      perform app.resync_order_line(v_resync[n], v_old_types[n]);
    end loop;
    perform app.refresh_order_stage(p_order);
  end if;

  perform set_config('app.editing_order', '', true);
  return 'Order updated.';
end;
$$;

-------------------------------------------------------------------------------
-- Repair photos: same guards as order photos
-------------------------------------------------------------------------------
create trigger repair_photo_insert_guard before insert on public.repair_photos
  for each row execute function app.order_photo_insert_guard();
create trigger repair_photo_archive_guard before update on public.repair_photos
  for each row execute function app.order_photo_archive_guard();

-------------------------------------------------------------------------------
-- Material codes: case-insensitive numbering, shared with materials typed in while counting stock
-------------------------------------------------------------------------------
create or replace function app.next_material_code(p_business uuid, p_category text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prefix text := app.material_category_prefix(p_category);
  v_pattern text := '^' || v_prefix || '-(\d{1,9})$';
  v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_business::text || ':' || v_prefix, 0));
  select coalesce(max(n), 0) + 1 into v_n from (
    select substring(upper(code) from v_pattern)::bigint as n
      from public.stock_items where business_id = p_business and upper(code) ~ v_pattern
    union all
    select substring(upper(l.new_item ->> 'code') from v_pattern)::bigint
      from public.opening_batch_lines l join public.opening_batches b on b.id = l.batch_id
      where l.business_id = p_business and b.status in ('entering', 'draft') and upper(l.new_item ->> 'code') ~ v_pattern
  ) c;
  return v_prefix || '-' || lpad(v_n::text, 3, '0');
end;
$$;

-- For the stock-entry screen: the next code for a new material in a category.
create or replace function public.next_material_code(p_business_id uuid, p_category text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only staff who count stock can do this.' using errcode = '42501';
  end if;
  return app.next_material_code(p_business_id, p_category);
end;
$$;
revoke all on function public.next_material_code(uuid, text) from public, anon;
grant execute on function public.next_material_code(uuid, text) to authenticated;
comment on function public.next_material_code is 'Intentional SECURITY DEFINER: role check inside; returns a code only.';

-------------------------------------------------------------------------------
-- Counting a product by code also needs its selling price
-------------------------------------------------------------------------------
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

-------------------------------------------------------------------------------
-- A job material's price: only for a material on the job, while the job is open
-------------------------------------------------------------------------------
create or replace function public.set_job_material_price(p_job uuid, p_item uuid, p_price_minor numeric, p_unit text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.production_jobs;
  v_item public.stock_items;
  v_factor numeric;
begin
  select * into j from public.production_jobs where id = p_job;
  if j.id is null or not app.can_view_costs(j.business_id) then
    raise exception 'Only an owner (or a production manager allowed to see costs) can price materials.' using errcode = '42501';
  end if;
  if j.status in ('completed', 'cancelled') then
    raise exception 'This job is %, so its prices are fixed.', j.status using errcode = 'P0001';
  end if;
  select * into v_item from public.stock_items where id = p_item and business_id = j.business_id;
  if v_item.id is null or v_item.kind = 'finished_good'
     or not exists (select 1 from public.job_materials where job_id = p_job and stock_item_id = p_item) then
    raise exception 'Add the material to the job first.' using errcode = 'P0001';
  end if;
  if p_price_minor is null then
    delete from public.job_material_prices where job_id = p_job and stock_item_id = p_item;
    return;
  end if;
  if p_price_minor < 0 or p_price_minor > 100000000000 then
    raise exception 'Enter the price in naira, like 1500.' using errcode = 'P0001';
  end if;
  v_factor := app.item_unit_factor(v_item, coalesce(nullif(btrim(p_unit), ''), v_item.base_unit));
  insert into public.job_material_prices (business_id, job_id, stock_item_id, unit_cost, updated_by)
  values (j.business_id, p_job, p_item, round(p_price_minor / v_factor, 6), (select auth.uid()))
  on conflict (job_id, stock_item_id) do update
    set unit_cost = excluded.unit_cost, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

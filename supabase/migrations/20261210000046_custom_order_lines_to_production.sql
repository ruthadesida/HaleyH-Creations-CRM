-- 2026-12-11: a made-to-order item typed in as a description (no catalogue product picked) never reached
-- production: confirm_order skipped it, so the production manager had nothing to pick up.
--
-- Now each such line gets its own one-off finished-goods item (named from the line, linked to the order line
-- instead of a product variant) and a production job, when the order is confirmed. The rest of the flow is the
-- same as for catalogue products: QC passes the piece into finished goods at its job cost, it is reserved for
-- the order, and dispatch takes it out of stock. Confirmed orders that missed their job are given one here.

-------------------------------------------------------------------------------
-- One-off finished goods: tied to one order line instead of a product variant.
-------------------------------------------------------------------------------
alter table public.stock_items add column order_item_id uuid;
alter table public.stock_items
  add constraint stock_items_order_item_key unique (order_item_id),
  add constraint stock_items_order_item_fk foreign key (business_id, order_item_id) references public.order_items (business_id, id);
alter table public.stock_items drop constraint stock_items_check;
alter table public.stock_items add constraint stock_items_check check (
  (kind = 'finished_good') = (variant_id is not null or order_item_id is not null)
  and not (variant_id is not null and order_item_id is not null)
);
comment on column public.stock_items.order_item_id is
  'Set for a one-off made-to-order piece (an order line with no catalogue product). Never set with variant_id.';

-- The stock item an order line is fulfilled from: its product variant's, or its own one-off piece.
create or replace function app.order_item_stock_item(p_item uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.id from public.order_items i join public.stock_items s on s.variant_id = i.variant_id where i.id = p_item),
    (select s.id from public.stock_items s where s.order_item_id = p_item)
  )
$$;

-- Creates (once) the one-off finished-goods item for a custom made-to-order line.
create or replace function app.one_off_stock_item(p_item uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.order_items;
  o public.orders;
  v_id uuid;
  v_line integer;
  v_code text;
  v_category public.product_category;
begin
  select id into v_id from public.stock_items where order_item_id = p_item;
  if v_id is not null then
    return v_id;
  end if;
  select * into i from public.order_items where id = p_item;
  select * into o from public.orders where id = i.order_id;
  select category into v_category from public.products where id = i.product_id;
  select count(*) into v_line from public.order_items x
    where x.order_id = i.order_id and (x.created_at, x.id) <= (i.created_at, i.id);
  v_code := coalesce(o.order_number, 'ORDER') || '-' || v_line;
  -- Codes are unique per business; fall back to the line's id if this one is taken.
  if exists (select 1 from public.stock_items where business_id = i.business_id and lower(code) = lower(v_code)) then
    v_code := v_code || '-' || upper(substr(replace(i.id::text, '-', ''), 1, 6));
  end if;
  insert into public.stock_items (business_id, kind, code, name, category, colour, base_unit, order_item_id)
  values (i.business_id, 'finished_good', v_code,
          left(i.description || coalesce(' · ' || nullif(btrim(concat_ws(' ', i.size, i.colour)), ''), ''), 200),
          v_category::text, i.colour, case when v_category = 'shoes' then 'pair' else 'pc' end, i.id)
  returning id into v_id;
  return v_id;
end;
$$;

-------------------------------------------------------------------------------
-- The production job for an order line (catalogue product or custom piece).
-------------------------------------------------------------------------------
create or replace function app.create_order_line_job(p_order uuid, p_item uuid, p_qty numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  i public.order_items;
  v_variant public.product_variants;
  v_bom public.boms;
  v_item uuid;
  v_job uuid;
begin
  select * into o from public.orders where id = p_order;
  select * into i from public.order_items where id = p_item and order_id = p_order;
  if i.id is null or p_qty <= 0 or exists (select 1 from public.production_jobs where order_item_id = p_item) then
    return null;
  end if;
  if i.variant_id is not null then
    select * into v_variant from public.product_variants where id = i.variant_id;
    select * into v_bom from public.boms where product_id = v_variant.product_id and status = 'active' and not is_one_off;
    v_item := app.order_item_stock_item(i.id);
  else
    v_item := app.one_off_stock_item(i.id);
  end if;
  insert into public.production_jobs (business_id, kind, order_item_id, product_id, variant_id, finished_item_id, planned_qty,
    bom_id, bom_version, instructions, due_date, notes, labour_cost, other_cost, created_by)
  values (o.business_id, 'order', i.id, coalesce(v_variant.product_id, i.product_id), v_variant.id, v_item, p_qty,
    v_bom.id, v_bom.version, v_bom.instructions, o.promised_date,
    'For order ' || o.order_number || coalesce(' · ' || nullif(btrim(concat_ws(' ', i.size, i.colour)), ''), ''),
    coalesce(v_bom.labour_cost, 0) * p_qty, coalesce(v_bom.other_cost, 0) * p_qty, coalesce((select auth.uid()), o.confirmed_by))
  returning id into v_job;
  if v_bom.id is not null then
    insert into public.job_materials (business_id, job_id, stock_item_id, planned_qty_base)
    select o.business_id, v_job, l.stock_item_id, round(sum(l.qty_base * p_qty * (1 + l.wastage_pct / 100)), 4)
    from public.bom_lines l where l.bom_id = v_bom.id and (l.variant_id is null or l.variant_id = v_variant.id)
    group by l.stock_item_id;
  end if;
  return v_job;
end;
$$;

create or replace function public.confirm_order(p_order uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  i public.order_items;
  v_got numeric;
  v_make numeric;
  v_jobs integer := 0;
begin
  o := app.lock_order(p_order);
  if o.status = 'cancelled' then
    raise exception 'This order is cancelled.' using errcode = 'P0001';
  end if;
  if o.confirmed_at is not null then
    return 0; -- already confirmed (double tap)
  end if;
  if not exists (select 1 from public.order_items where order_id = p_order) then
    raise exception 'Add at least one item before confirming.' using errcode = 'P0001';
  end if;
  update public.orders set confirmed_at = now(), confirmed_by = (select auth.uid()) where id = p_order;
  perform 1 from public.stock_items where variant_id in (select variant_id from public.order_items where order_id = p_order)
    order by id for update;

  for i in select * from public.order_items where order_id = p_order order by created_at, id loop
    if i.variant_id is null and i.item_type <> 'made_to_order' then
      continue; -- a custom ready-made line: nothing in stock to reserve and nothing to make
    end if;
    v_got := 0;
    if i.item_type = 'ready_made' then
      v_got := app.reserve_for_order_item(i.id, i.quantity);
    end if;
    v_make := i.quantity - v_got;
    if v_make > 0 and app.create_order_line_job(p_order, i.id, v_make) is not null then
      v_jobs := v_jobs + 1;
    end if;
  end loop;
  perform app.refresh_order_stage(p_order);
  return v_jobs;
end;
$$;

-------------------------------------------------------------------------------
-- Order progress: a custom line with its own piece is tracked like any other line.
-------------------------------------------------------------------------------
create or replace function app.refresh_order_stage(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_stage public.fulfilment_stage;
begin
  select * into o from public.orders where id = p_order;
  if o.status = 'cancelled' or o.confirmed_at is null or o.fulfilment_stage = 'delivered' then
    return;
  end if;
  if exists (select 1 from public.order_items where order_id = p_order)
     and not exists (select 1 from public.order_items where order_id = p_order and dispatched_quantity < quantity) then
    v_stage := 'dispatched';
  elsif exists (select 1 from public.production_jobs j join public.order_items i on i.id = j.order_item_id
                where i.order_id = p_order and j.status not in ('completed', 'cancelled')) then
    v_stage := 'in_production';
  elsif exists (
    -- A custom made-to-order line with no piece to track can't be called ready on its own.
    select 1 from public.order_items i
    where i.order_id = p_order and i.item_type = 'made_to_order' and i.dispatched_quantity < i.quantity
      and app.order_item_stock_item(i.id) is null
  ) then
    v_stage := 'confirmed';
  elsif not exists (
    select 1 from public.order_items i
    where i.order_id = p_order and app.order_item_stock_item(i.id) is not null and i.dispatched_quantity
      + coalesce((select sum(qty_base) from public.stock_reservations r where r.source_type = 'sales_order' and r.source_id = i.id and r.status = 'active'), 0)
      < i.quantity
  ) then
    v_stage := 'ready_for_dispatch';
  else
    v_stage := 'confirmed';
  end if;
  if v_stage is distinct from o.fulfilment_stage then
    -- Written by this definer function: the stage is derived, so the manual-move rule doesn't apply.
    update public.orders set fulfilment_stage = v_stage where id = p_order;
  end if;
end;
$$;

revoke all on function app.one_off_stock_item(uuid) from public, anon, authenticated;
revoke all on function app.create_order_line_job(uuid, uuid, numeric) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Confirmed orders whose custom made-to-order lines never got a job.
-------------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select i.order_id, i.id, i.quantity - i.dispatched_quantity as qty
    from public.order_items i join public.orders o on o.id = i.order_id
    where o.confirmed_at is not null and o.status <> 'cancelled' and o.fulfilment_stage < 'dispatched'
      and i.variant_id is null and i.item_type = 'made_to_order' and i.dispatched_quantity < i.quantity
      and not exists (select 1 from public.production_jobs j where j.order_item_id = i.id)
    order by o.created_at, i.created_at, i.id
  loop
    perform app.create_order_line_job(r.order_id, r.id, r.qty);
    perform app.refresh_order_stage(r.order_id);
  end loop;
end $$;

-- 2026-12-10: review fixes for 0046 (typed-in made-to-order items to production).
--  * Dispatch never blocks on a one-off piece that QC didn't pass into stock (job cancelled, piece rejected, made
--    outside the app, or an order already under way before 0046): only the reserved, QC-passed piece leaves
--    stock; the rest goes out with no stock movement, as custom lines always did.
--  * The new stock_items.order_item_id column is readable like the other non-cost columns.

grant select (order_item_id) on public.stock_items to authenticated;

create or replace function public.dispatch_order(
  p_order uuid, p_location uuid, p_effective_date date, p_courier text, p_tracking text, p_lines jsonb, p_idempotency_key uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_existing public.order_dispatches;
  v_balance bigint;
  v_line jsonb;
  i public.order_items;
  v_qty integer;
  v_stock uuid;
  v_res public.stock_reservations;
  v_take numeric;
  v_lines jsonb := '[]'::jsonb;
  v_id uuid;
  v_n integer;
  v_doc uuid;
begin
  o := app.lock_order(p_order);
  if p_idempotency_key is null then
    raise exception 'Missing idempotency key.' using errcode = 'P0001';
  end if;
  select * into v_existing from public.order_dispatches where business_id = o.business_id and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.order_id <> p_order then
      raise exception 'This request was already used for a different dispatch. Refresh the page and try again.' using errcode = 'P0001';
    end if;
    return v_existing.id;
  end if;
  if o.status = 'cancelled' then
    raise exception 'This order is cancelled.' using errcode = 'P0001';
  end if;
  if o.confirmed_at is null then
    raise exception 'Confirm the order before dispatching it. A quotation is not a sale.' using errcode = 'P0001';
  end if;
  if o.fulfilment_stage >= 'dispatched' then
    raise exception 'Everything on this order has already gone out.' using errcode = 'P0001';
  end if;
  select balance_minor into v_balance from public.order_summaries where id = p_order;
  if v_balance > 0 and o.unpaid_dispatch_approved_at is null then
    raise exception '₦% is still owed. An owner must approve dispatching before it is paid.',
      to_char(v_balance / 100.0, 'FM999,999,999,990.00') using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.locations where id = p_location and business_id = o.business_id and archived_at is null and kind <> 'quarantine') then
    raise exception 'Choose where the goods leave from (not Quarantine: only QC-passed stock can be dispatched).' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Choose what is going out.' using errcode = 'P0001';
  end if;

  update public.businesses set next_dispatch_number = next_dispatch_number + 1
    where id = o.business_id returning next_dispatch_number - 1 into v_n;
  insert into public.order_dispatches (business_id, number, order_id, location_id, dispatched_on, courier_name,
    tracking_reference, dispatched_by, idempotency_key)
  values (o.business_id, 'DN-' || lpad(v_n::text, 5, '0'), p_order, p_location, p_effective_date,
    nullif(btrim(p_courier), ''), nullif(btrim(p_tracking), ''), (select auth.uid()), p_idempotency_key)
  returning id into v_id;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into i from public.order_items where id = (v_line ->> 'item')::uuid and order_id = p_order for update;
    if i.id is null then
      raise exception 'That item is not on this order.' using errcode = 'P0001';
    end if;
    v_qty := (v_line ->> 'qty')::integer;
    if v_qty is null or v_qty <= 0 then
      continue;
    end if;
    if i.dispatched_quantity + v_qty > i.quantity then
      raise exception 'Only % of "%" is still to go out.', i.quantity - i.dispatched_quantity, i.description using errcode = 'P0001';
    end if;
    update public.order_items set dispatched_quantity = dispatched_quantity + v_qty,
      dispatched_at = case when dispatched_quantity + v_qty = quantity then now() else dispatched_at end
      where id = i.id;
    insert into public.order_dispatch_lines (business_id, dispatch_id, order_item_id, quantity) values (o.business_id, v_id, i.id, v_qty);
    v_stock := app.order_item_stock_item(i.id);
    if v_stock is not null then
      -- Use up this line's reservation first; anything more must be unreserved (the engine checks).
      v_take := v_qty;
      for v_res in select * from public.stock_reservations
        where source_type = 'sales_order' and source_id = i.id and status = 'active' order by created_at for update
      loop
        exit when v_take <= 0;
        if v_res.qty_base <= v_take then
          v_take := v_take - v_res.qty_base;
          update public.stock_reservations set qty_base = 0, status = 'consumed', closed_at = now() where id = v_res.id;
        else
          update public.stock_reservations set qty_base = qty_base - v_take where id = v_res.id;
          v_take := 0;
        end if;
      end loop;
      if exists (select 1 from public.stock_items where id = v_stock and order_item_id is not null) then
        -- A one-off piece leaves stock only as far as QC passed it (it was reserved for this line). Anything more
        -- was made outside the job (job cancelled, piece rejected, or made before 0046): nothing to take out.
        if v_qty - v_take > 0 then
          v_lines := v_lines || jsonb_build_object('item', v_stock, 'location', p_location, 'qty', -(v_qty - v_take));
        end if;
      else
        v_lines := v_lines || jsonb_build_object('item', v_stock, 'location', p_location, 'qty', -v_qty);
      end if;
    end if;
  end loop;

  if not exists (select 1 from public.order_dispatch_lines where dispatch_id = v_id) then
    raise exception 'Enter how many of each item are going out.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(v_lines) > 0 then
    v_doc := app.post_stock_document(o.business_id, 'customer_dispatch', p_effective_date, v_lines, p_idempotency_key,
      'Order ' || o.order_number, 'order_dispatch', v_id);
    update public.order_dispatches set document_id = v_doc where id = v_id;
  elsif p_effective_date > (now() at time zone 'Africa/Lagos')::date then
    raise exception 'The date cannot be in the future.' using errcode = 'P0001';
  end if;

  update public.orders set
    courier_name = coalesce(nullif(btrim(p_courier), ''), courier_name),
    tracking_reference = coalesce(nullif(btrim(p_tracking), ''), tracking_reference)
    where id = p_order;
  perform app.refresh_order_stage(p_order);
  return v_id;
end;
$$;

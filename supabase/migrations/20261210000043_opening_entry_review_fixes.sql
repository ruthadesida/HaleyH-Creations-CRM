-- Review fixes for staff opening-stock entry and order photos (2026-12-10).
--  1. The office now sees every kind of stock, so it must see the movements too (or on-hand shows 0).
--  2. The same new material, or the same item at the same place, can't be counted on two open lists.
--  3. An owner can send a list back to its author to fix, instead of discarding it.
--  4. Photo archiving records who did it and can't be undone by editing the row.
--  5. Audit trail on order photos, measurements, products and variants.

-------------------------------------------------------------------------------
-- 1. Stock movements: same audience as stock items (the column grant still hides unit_cost)
-------------------------------------------------------------------------------
drop policy if exists "read stock movements by role" on public.stock_movements;
create policy "read stock movements by role" on public.stock_movements
  for select to authenticated using (app.is_production(business_id) or app.is_office(business_id));

-------------------------------------------------------------------------------
-- 2. add_opening_entry: refuse double counting across open lists and the catalogue
-------------------------------------------------------------------------------
create or replace function public.add_opening_entry(p_business_id uuid, p_line jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutover date;
  v_batch uuid;
  v_n integer;
  v_no integer;
  v_line jsonb;
  v record;
  v_other record;
  v_name text;
  v_code text;
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only an owner, the production manager or the front office can prepare opening stock.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_line) is distinct from 'object' then
    raise exception 'Fill in the item.' using errcode = 'P0001';
  end if;
  select cutover_date into v_cutover from public.businesses where id = p_business_id for update;
  if v_cutover is null then
    raise exception 'An owner must set the cutover date in Settings first. Opening stock is dated at cutover.' using errcode = 'P0001';
  end if;

  select id into v_batch from public.opening_batches
    where business_id = p_business_id and status = 'entering' and created_by = (select auth.uid())
    order by created_at desc limit 1 for update;
  if v_batch is null then
    update public.businesses set next_batch_number = next_batch_number + 1
      where id = p_business_id returning next_batch_number - 1 into v_n;
    insert into public.opening_batches (business_id, reference, effective_date, status, notes, created_by)
    values (p_business_id, 'OB-' || lpad(v_n::text, 4, '0'), v_cutover, 'entering', 'Entered item by item', (select auth.uid()))
    returning id into v_batch;
  end if;

  select coalesce(max(line_no), 0) + 1 into v_no from public.opening_batch_lines where batch_id = v_batch;
  if v_no > 2000 then
    raise exception 'This list has 2,000 lines. Send it for approval and start another.' using errcode = 'P0001';
  end if;
  v_line := (p_line - 'line') || jsonb_build_object('line', v_no);

  -- No double counting. The business row lock above serialises concurrent entries.
  if nullif(btrim(v_line ->> 'item_id'), '') is null then
    v_name := lower(btrim(coalesce(v_line ->> 'name', '')));
    v_code := lower(btrim(coalesce(v_line ->> 'code', '')));
    if v_name <> '' then
      select i.code into v_other from public.stock_items i
        where i.business_id = p_business_id and i.archived_at is null and lower(btrim(i.name)) = v_name limit 1;
      if found then
        raise exception 'There is already an item called "%" (%). Search for it and pick it instead.', btrim(v_line ->> 'name'), v_other.code
          using errcode = 'P0001';
      end if;
      select b.reference, b.id = v_batch as mine, coalesce(nullif(p.full_name, ''), 'a colleague') as who into v_other
        from public.opening_batch_lines l
        join public.opening_batches b on b.id = l.batch_id
        left join public.profiles p on p.id = b.created_by
        where l.business_id = p_business_id and b.status in ('entering', 'draft') and l.stock_item_id is null
          and lower(btrim(l.new_item ->> 'name')) = v_name
          and not (b.id = v_batch and lower(l.new_item ->> 'code') = v_code)
        limit 1;
      if found then
        if v_other.mine then
          raise exception '"%" is already on your list. Pick it from the search instead of adding it again.', btrim(v_line ->> 'name')
            using errcode = 'P0001';
        end if;
        raise exception '"%" is already on list % (entered by %). Ask them, or wait until it is approved.', btrim(v_line ->> 'name'),
          v_other.reference, v_other.who using errcode = 'P0001';
      end if;
    end if;
  elsif nullif(btrim(v_line ->> 'location_id'), '') is not null then
    select b.reference, coalesce(nullif(p.full_name, ''), 'a colleague') as who into v_other
      from public.opening_batch_lines l
      join public.opening_batches b on b.id = l.batch_id
      left join public.profiles p on p.id = b.created_by
      where l.business_id = p_business_id and b.status in ('entering', 'draft') and b.id <> v_batch
        and l.stock_item_id::text = btrim(v_line ->> 'item_id') and l.location_id::text = btrim(v_line ->> 'location_id')
      limit 1;
    if found then
      raise exception 'This item at this place is already counted on list % (entered by %).', v_other.reference, v_other.who
        using errcode = 'P0001';
    end if;
  end if;

  -- Checked together with the list so far, so the same item and place can't be entered twice.
  select * into v from public.validate_opening_lines(p_business_id, app.opening_batch_check_lines(v_batch) || jsonb_build_array(v_line))
    where line = v_no;
  if not v.ok then
    raise exception '%', v.message using errcode = 'P0001';
  end if;

  insert into public.opening_batch_lines (
    business_id, batch_id, line_no, stock_item_id, new_item, location_id, quantity, unit, qty_base, unit_cost, cost_base
  ) values (
    p_business_id, v_batch, v_no, v.stock_item_id,
    case when v.stock_item_id is null then jsonb_build_object(
      'code', btrim(v_line ->> 'code'), 'name', btrim(v_line ->> 'name'), 'kind', v_line ->> 'kind', 'base_unit', v.base_unit,
      'category', nullif(btrim(v_line ->> 'category'), ''), 'colour', nullif(btrim(v_line ->> 'colour'), '')) end,
    (v_line ->> 'location_id')::uuid, (v_line ->> 'quantity')::numeric, btrim(v_line ->> 'unit'), v.qty_base,
    nullif(btrim(v_line ->> 'unit_cost'), '')::numeric, v.cost_base
  );
  return v_batch;
end;
$$;

-------------------------------------------------------------------------------
-- 3. Send a list back, and say which lines are wrong
-------------------------------------------------------------------------------
-- An owner sends a list that is waiting for approval back to its author to fix.
create or replace function public.return_opening_batch(p_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.opening_batches;
begin
  select * into b from public.opening_batches where id = p_batch_id;
  if b.id is null or not app.is_owner(b.business_id) then
    raise exception 'Only an owner can send a list back.' using errcode = '42501';
  end if;
  perform 1 from public.businesses where id = b.business_id for update;
  select * into b from public.opening_batches where id = p_batch_id for update;
  if b.status = 'entering' then
    return; -- already sent back
  end if;
  if b.status <> 'draft' then
    raise exception 'This list is % and can''t be sent back.', b.status using errcode = 'P0001';
  end if;
  if exists (select 1 from public.opening_batches where business_id = b.business_id and status = 'entering'
               and created_by = b.created_by and id <> b.id) then
    raise exception 'Its author is already adding items to another list. Ask them to send or discard that one first.' using errcode = 'P0001';
  end if;
  update public.opening_batches set status = 'entering' where id = b.id;
end;
$$;

-- The lines of an unposted list that can't be posted as they are, with the reason.
-- Owners and production see any list; other staff their own.
create or replace function public.opening_batch_problems(p_batch_id uuid)
returns table (line integer, message text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  b public.opening_batches;
begin
  select * into b from public.opening_batches where id = p_batch_id;
  if b.id is null or not (app.is_production(b.business_id)
      or (app.can_prepare_opening(b.business_id) and b.created_by = (select auth.uid()))) then
    raise exception 'You cannot see this list.' using errcode = '42501';
  end if;
  if b.status not in ('entering', 'draft') then
    return;
  end if;
  return query select v.line, v.message
    from public.validate_opening_lines(b.business_id, app.opening_batch_check_lines(b.id)) v where not v.ok order by v.line;
end;
$$;

revoke all on function public.return_opening_batch(uuid), public.opening_batch_problems(uuid) from public, anon;
grant execute on function public.return_opening_batch(uuid), public.opening_batch_problems(uuid) to authenticated;
comment on function public.return_opening_batch is 'Intentional SECURITY DEFINER: owners send a waiting list back to its author.';
comment on function public.opening_batch_problems is 'Intentional SECURITY DEFINER: validation messages only, for people who can see the list.';
comment on function public.add_opening_entry is 'Intentional SECURITY DEFINER: the caller''s own list only; refuses items already on another open list or in the catalogue.';

-------------------------------------------------------------------------------
-- 4. Photo archiving: stamped by the database, one way only
-------------------------------------------------------------------------------
create or replace function app.order_photo_archive_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.archived_at is not null and (new.archived_at is distinct from old.archived_at or new.archived_by is distinct from old.archived_by) then
    raise exception 'A removed photo stays removed.' using errcode = 'P0001';
  end if;
  if old.archived_at is null and new.archived_at is not null then
    new.archived_at := now();
    new.archived_by := auth.uid();
  elsif new.archived_at is null then
    new.archived_by := null;
  end if;
  return new;
end;
$$;

drop trigger if exists order_photo_archive_guard on public.order_photos;
create trigger order_photo_archive_guard before update on public.order_photos
  for each row execute function app.order_photo_archive_guard();

-------------------------------------------------------------------------------
-- 5. Audit trail
-------------------------------------------------------------------------------
drop trigger if exists audit_order_photos on public.order_photos;
create trigger audit_order_photos after insert or update on public.order_photos
  for each row execute function app.write_audit();
drop trigger if exists audit_order_measurements on public.order_measurements;
-- One sheet per order (keyed by order_id, no id column), so it gets its own small audit function.
create or replace function app.write_audit_order_measurements()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if tg_op = 'UPDATE' and to_jsonb(old) - 'updated_at' = to_jsonb(new) - 'updated_at' then
    return new;
  end if;
  insert into public.audit_log (business_id, table_name, record_id, action, actor, old_data, new_data)
  values (new.business_id, tg_table_name, new.order_id, lower(tg_op), (select auth.uid()),
          case when tg_op = 'UPDATE' then to_jsonb(old) end, to_jsonb(new));
  return new;
end;
$fn$;
revoke all on function app.write_audit_order_measurements() from public, anon, authenticated;
create trigger audit_order_measurements after insert or update on public.order_measurements
  for each row execute function app.write_audit_order_measurements();
drop trigger if exists audit_products on public.products;
create trigger audit_products after insert or update on public.products
  for each row execute function app.write_audit();
drop trigger if exists audit_product_variants on public.product_variants;
create trigger audit_product_variants after insert or update on public.product_variants
  for each row execute function app.write_audit();

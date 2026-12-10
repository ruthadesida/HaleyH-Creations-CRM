-- Second review of 2026-12-10:
--  1. The "already on another open list" check now uses the item validation resolved, so a catalogue code
--     (instead of an item id) or an upper-case id can't get past it.
--  2. A photo can't be inserted already marked as removed.

create or replace function app.opening_item_on_other_list(p_business_id uuid, p_batch uuid, p_item uuid, p_location uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'This item at this place is already counted on list ' || b.reference || ' (entered by '
         || coalesce(nullif(p.full_name, ''), 'a colleague') || ').'
  from public.opening_batch_lines l
  join public.opening_batches b on b.id = l.batch_id
  left join public.profiles p on p.id = b.created_by
  where l.business_id = p_business_id and b.status in ('entering', 'draft') and b.id <> p_batch
    and l.stock_item_id = p_item and l.location_id = p_location
  limit 1
$$;
revoke all on function app.opening_item_on_other_list(uuid, uuid, uuid, uuid) from public, anon, authenticated;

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
  v_msg text;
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

  -- A brand-new item: its name mustn't already be in the catalogue or on an open list.
  -- (The business row lock above serialises concurrent entries.)
  if nullif(btrim(v_line ->> 'item_id'), '') is null then
    v_name := lower(btrim(coalesce(v_line ->> 'name', '')));
    v_code := lower(btrim(coalesce(v_line ->> 'code', '')));
    if v_name <> '' then
      select i.code into v_other from public.stock_items i
        where i.business_id = p_business_id and i.archived_at is null and lower(btrim(i.name)) = v_name
          and lower(i.code) <> v_code limit 1;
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
  end if;

  -- Checked together with the list so far, so the same item and place can't be entered twice.
  select * into v from public.validate_opening_lines(p_business_id, app.opening_batch_check_lines(v_batch) || jsonb_build_array(v_line))
    where line = v_no;
  if not v.ok then
    raise exception '%', v.message using errcode = 'P0001';
  end if;
  -- ... nor on someone else's open list (using the item validation resolved, however it was given).
  if v.stock_item_id is not null then
    v_msg := app.opening_item_on_other_list(p_business_id, v_batch, v.stock_item_id, (v_line ->> 'location_id')::uuid);
    if v_msg is not null then
      raise exception '%', v_msg using errcode = 'P0001';
    end if;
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

-- A new photo always starts on the order (not removed).
create or replace function app.order_photo_insert_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.archived_at := null;
  new.archived_by := null;
  return new;
end;
$$;
drop trigger if exists order_photo_insert_guard on public.order_photos;
create trigger order_photo_insert_guard before insert on public.order_photos
  for each row execute function app.order_photo_insert_guard();

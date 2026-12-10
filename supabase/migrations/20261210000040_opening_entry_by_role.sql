-- Opening stock entered item by item on a phone, by the people who know the stock (owner request 2026-12-10):
--   * the production manager counts raw materials and packaging;
--   * the front office counts finished goods (products, by size/colour);
--   * owners can count anything, and still approve every list before it becomes stock.
-- Costs stay optional: a blank cost is "unknown" (the item is flagged), never ₦0.
-- The front office may also add products without a selling price, so finished goods can be counted before an
-- owner prices them. Selling prices stay owners-only.
--
-- A list being entered has status 'entering'. Its author adds and removes lines, then sends it for approval
-- (status 'draft', the existing "needs your approval" state). Nothing reaches the stock ledger until an owner
-- posts it through the unchanged post_opening_batch.

alter table public.opening_batches drop constraint if exists opening_batches_status_check;
alter table public.opening_batches add constraint opening_batches_status_check
  check (status in ('entering', 'draft', 'posted', 'reversed', 'discarded'));
create index if not exists opening_batches_entering_idx on public.opening_batches (business_id, created_by) where status = 'entering';

-------------------------------------------------------------------------------
-- Who may count what
-------------------------------------------------------------------------------
create or replace function app.can_prepare_opening(bid uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(app.member_role(bid)::text in ('owner', 'production_manager', 'front_office'), false) $$;

create or replace function app.can_count_kind(bid uuid, p_kind text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(case app.member_role(bid)::text
    when 'owner' then true
    when 'production_manager' then p_kind in ('raw_material', 'packaging')
    when 'front_office' then p_kind = 'finished_good'
    else false end, false)
$$;
grant execute on function app.can_prepare_opening(uuid), app.can_count_kind(uuid, text) to authenticated;

-------------------------------------------------------------------------------
-- Validation: as before (20261104000010), plus the role check per line
-------------------------------------------------------------------------------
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

-------------------------------------------------------------------------------
-- CSV batches: anyone who may count (each line still checked for their role)
-------------------------------------------------------------------------------
create or replace function public.save_opening_batch(
  p_business_id uuid, p_file_name text, p_notes text, p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch uuid;
  v_n integer;
  v_cutover date;
  v_bad integer;
  l jsonb;
  v record;
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only an owner, the production manager or the front office can prepare opening stock.' using errcode = '42501';
  end if;
  select cutover_date into v_cutover from public.businesses where id = p_business_id for update;
  if v_cutover is null then
    raise exception 'An owner must set the cutover date in Settings first. Opening balances are dated at cutover.' using errcode = 'P0001';
  end if;
  select count(*) into v_bad from public.validate_opening_lines(p_business_id, p_lines) where not ok;
  if v_bad > 0 then
    raise exception '% line(s) have problems. Fix them in the preview before saving.', v_bad using errcode = 'P0001';
  end if;

  update public.businesses set next_batch_number = next_batch_number + 1
    where id = p_business_id returning next_batch_number - 1 into v_n;
  insert into public.opening_batches (business_id, reference, effective_date, file_name, notes, created_by)
  values (p_business_id, 'OB-' || lpad(v_n::text, 4, '0'), v_cutover, nullif(btrim(p_file_name), ''),
          nullif(btrim(p_notes), ''), (select auth.uid()))
  returning id into v_batch;

  for l in select * from jsonb_array_elements(p_lines) loop
    select * into v from public.validate_opening_lines(p_business_id, jsonb_build_array(l));
    insert into public.opening_batch_lines (
      business_id, batch_id, line_no, stock_item_id, new_item, location_id, quantity, unit, qty_base, unit_cost, cost_base
    ) values (
      p_business_id, v_batch, (l ->> 'line')::integer, v.stock_item_id,
      case when v.stock_item_id is null then jsonb_build_object(
        'code', btrim(l ->> 'code'), 'name', btrim(l ->> 'name'), 'kind', l ->> 'kind', 'base_unit', v.base_unit,
        'category', nullif(btrim(l ->> 'category'), ''), 'colour', nullif(btrim(l ->> 'colour'), '')) end,
      (l ->> 'location_id')::uuid, (l ->> 'quantity')::numeric, btrim(l ->> 'unit'), v.qty_base,
      nullif(btrim(l ->> 'unit_cost'), '')::numeric, v.cost_base
    );
  end loop;
  return v_batch;
end;
$$;

-------------------------------------------------------------------------------
-- Entering a list item by item
-------------------------------------------------------------------------------
-- The saved lines of a batch, in the shape validate_opening_lines takes.
create or replace function app.opening_batch_check_lines(p_batch uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'line', r.line_no, 'item_id', r.stock_item_id, 'code', r.new_item ->> 'code', 'name', r.new_item ->> 'name',
      'kind', r.new_item ->> 'kind', 'base_unit', r.new_item ->> 'base_unit', 'location_id', r.location_id,
      'quantity', r.quantity, 'unit', r.unit, 'unit_cost', r.unit_cost) order by r.line_no), '[]'::jsonb)
  from public.opening_batch_lines r where r.batch_id = p_batch
$$;

-- Adds one line to the caller's list (started on the first line). Returns the batch id.
-- p_line: { item_id? | code, name, kind, base_unit, category?, colour? , location_id, quantity, unit, unit_cost? }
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

-- Removes a line from the caller's own list while it is still being entered.
create or replace function public.remove_opening_entry(p_line_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch public.opening_batches;
begin
  select b.* into v_batch from public.opening_batches b join public.opening_batch_lines l on l.batch_id = b.id
    where l.id = p_line_id for update of b;
  if v_batch.id is null or v_batch.created_by is distinct from (select auth.uid()) or not app.can_prepare_opening(v_batch.business_id) then
    raise exception 'You can only change your own list.' using errcode = '42501';
  end if;
  if v_batch.status <> 'entering' then
    raise exception 'This list has been sent for approval and can''t be changed.' using errcode = 'P0001';
  end if;
  delete from public.opening_batch_lines where id = p_line_id;
end;
$$;

-- Sends the caller's list to the owners for approval.
create or replace function public.submit_opening_batch(p_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch public.opening_batches;
begin
  select * into v_batch from public.opening_batches where id = p_batch_id for update;
  if v_batch.id is null or v_batch.created_by is distinct from (select auth.uid()) or not app.can_prepare_opening(v_batch.business_id) then
    raise exception 'You can only send your own list.' using errcode = '42501';
  end if;
  if v_batch.status = 'draft' then
    return; -- already sent
  end if;
  if v_batch.status <> 'entering' then
    raise exception 'This list is % and can''t be sent.', v_batch.status using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.opening_batch_lines where batch_id = p_batch_id) then
    raise exception 'Add at least one item before sending the list.' using errcode = 'P0001';
  end if;
  update public.opening_batches set status = 'draft' where id = p_batch_id;
end;
$$;

-- Discarding: production and owners as before (drafts); the author of a list may discard their own.
create or replace function public.discard_opening_batch(p_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.opening_batches;
  v_bid uuid;
begin
  select business_id into v_bid from public.opening_batches where id = p_batch_id;
  if v_bid is null then
    raise exception 'You cannot change this batch.' using errcode = '42501';
  end if;
  perform 1 from public.businesses where id = v_bid for update;
  select * into b from public.opening_batches where id = p_batch_id for update;
  if not (app.is_production(v_bid) or (app.can_prepare_opening(v_bid) and b.created_by = (select auth.uid()))) then
    raise exception 'You cannot change this batch.' using errcode = '42501';
  end if;
  if b.status = 'discarded' then
    return;
  end if;
  if b.status not in ('draft', 'entering') then
    raise exception 'Only a list that hasn''t been posted can be discarded.' using errcode = 'P0001';
  end if;
  update public.opening_batches set status = 'discarded' where id = b.id;
end;
$$;

-- Which lines of a batch have a cost, without the cost itself (for people who can't see costs).
create or replace function public.opening_lines_with_cost(p_batch_id uuid)
returns setof integer
language sql
stable
security definer
set search_path = ''
as $$
  select l.line_no from public.opening_batch_lines l join public.opening_batches b on b.id = l.batch_id
  where l.batch_id = p_batch_id and l.unit_cost is not null
    and (app.is_production(b.business_id) or (app.can_prepare_opening(b.business_id) and b.created_by = (select auth.uid())))
  order by l.line_no
$$;

revoke all on function public.add_opening_entry, public.remove_opening_entry, public.submit_opening_batch,
  public.opening_lines_with_cost from public, anon;
grant execute on function public.add_opening_entry, public.remove_opening_entry, public.submit_opening_batch,
  public.opening_lines_with_cost to authenticated;
revoke all on function app.opening_batch_check_lines(uuid) from public, anon, authenticated;
comment on function public.add_opening_entry is 'Intentional SECURITY DEFINER: role checked per line (can_count_kind); the caller''s own list only.';
comment on function public.remove_opening_entry is 'Intentional SECURITY DEFINER: the author''s own list, while entering.';
comment on function public.submit_opening_batch is 'Intentional SECURITY DEFINER: the author sends their own list for owner approval.';
comment on function public.opening_lines_with_cost is 'Intentional SECURITY DEFINER: says which lines have a cost, never the cost.';
comment on function public.validate_opening_lines is 'Intentional SECURITY DEFINER: role check per line (raw/packaging: production; finished goods: front office; owners: all).';
comment on function public.save_opening_batch is 'Intentional SECURITY DEFINER: role check per line; validates every line.';
comment on function public.discard_opening_batch is 'Intentional SECURITY DEFINER: production/owner, or the author of the list; unposted lists only.';

-------------------------------------------------------------------------------
-- The front office reads its own lists
-------------------------------------------------------------------------------
create policy "staff read own opening batches" on public.opening_batches
  for select to authenticated
  using (created_by = (select auth.uid()) and app.can_prepare_opening(business_id));
create policy "staff read own opening lines" on public.opening_batch_lines
  for select to authenticated
  using (app.can_prepare_opening(business_id) and exists (
    select 1 from public.opening_batches b where b.id = batch_id and b.created_by = (select auth.uid())));

-------------------------------------------------------------------------------
-- The front office adds products without a selling price (owners price them)
-------------------------------------------------------------------------------
create policy "front office adds unpriced products" on public.products
  for insert to authenticated
  with check (app.is_office(business_id) and base_price_minor = 0);
create policy "front office adds unpriced variants" on public.product_variants
  for insert to authenticated
  with check (app.is_office(business_id) and price_minor is null);

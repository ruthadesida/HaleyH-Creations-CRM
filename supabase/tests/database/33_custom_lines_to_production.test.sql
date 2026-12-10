-- A made-to-order item typed in as a description (no catalogue product) goes to production when the order is
-- confirmed (migration 0046), and then follows the same path as a catalogue product: QC, kept for the order,
-- dispatched out of stock.
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(18);

grant usage on schema tests to authenticated;
create or replace function tests.loc(p_name text) returns uuid language sql stable security definer as $$
  select id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = p_name
$$;
create or replace function tests.piece(p_order uuid) returns uuid language sql stable security definer as $$
  select s.id from public.stock_items s join public.order_items i on i.id = s.order_item_id where i.order_id = p_order
$$;
create or replace function tests.piece_on_hand(p_order uuid) returns numeric language sql stable security definer as $$
  select coalesce(sum(quantity), 0) from public.stock_movements where stock_item_id = tests.piece(p_order)
$$;
create or replace function tests.reserved_for(p_order uuid) returns numeric language sql stable security definer as $$
  select coalesce(sum(r.qty_base), 0) from public.stock_reservations r join public.order_items i on i.id = r.source_id
  where r.source_type = 'sales_order' and r.status = 'active' and i.order_id = p_order
$$;
grant execute on all functions in schema tests to authenticated;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

select tests.login('a0000000-0000-0000-0000-000000000001');
update public.businesses set cutover_date = current_date - 5 where id = 'aaaaaaaa-0000-0000-0000-000000000000';
reset role;

-- The front office takes an order for a dress made to measure, typed in, plus a typed-in ready-made scarf.
select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'o', public.create_order('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  jsonb_build_array(
    jsonb_build_object('description', 'Wrap dress, made to measure', 'size', '12', 'colour', 'Emerald', 'quantity', 1,
      'unit_price_minor', 2500000, 'item_type', 'made_to_order'),
    jsonb_build_object('description', 'Silk scarf', 'quantity', 1, 'unit_price_minor', 500000, 'item_type', 'ready_made')),
  gen_random_uuid());
select is(public.confirm_order((select id from t where k = 'o')), 1, 'Confirming sends the typed-in made-to-order item to production');
insert into t select 'job', j.id from public.production_jobs j join public.order_items i on i.id = j.order_item_id
  where i.order_id = (select id from t where k = 'o');
select is((select count(*)::int from public.production_jobs j join public.order_items i on i.id = j.order_item_id
  where i.order_id = (select id from t where k = 'o')), 1, 'Only the made-to-order item gets a job, not the ready-made scarf');
select results_eq($$ select fulfilment_stage::text from public.orders where id = (select id from t where k = 'o') $$,
  array['in_production'], 'The order shows as being made');
select is(public.confirm_order((select id from t where k = 'o')), 0, 'Confirming twice makes no second job');
reset role;

select results_eq($$ select s.kind, s.name, s.variant_id is null, s.code in (o.order_number || '-1', o.order_number || '-2')
    from public.stock_items s join public.order_items i on i.id = s.order_item_id join public.orders o on o.id = i.order_id
    where o.id = (select id from t where k = 'o') $$,
  $$ values ('finished_good'::text, 'Wrap dress, made to measure · 12 Emerald'::text, true, true) $$,
  'The piece gets its own finished-goods record, named from the order line');
select throws_ok($$ insert into public.stock_items (business_id, kind, code, name, base_unit)
    values ('aaaaaaaa-0000-0000-0000-000000000000', 'finished_good', 'LOOSE', 'Loose', 'pc') $$,
  '23514', null, 'A finished good still needs a product variant or an order line');

-- The production manager sees and makes it.
select tests.login('a0000000-0000-0000-0000-000000000003');
select results_eq($$ select number is not null, kind, finished_item_id is not null, planned_qty from public.production_jobs where id = (select id from t where k = 'job') $$,
  $$ values (true, 'order'::text, true, 1.0000::numeric) $$, 'The production manager sees the job, to make one');
select is((select name from public.stock_items where id = (select finished_item_id from public.production_jobs where id = (select id from t where k = 'job'))),
  'Wrap dress, made to measure · 12 Emerald', '... and what it is');
select is((select order_id from public.job_order_reference((select id from t where k = 'job'))), (select id from t where k = 'o'),
  '... and which order it is for (so its photos and measurements show)');
select lives_ok($$ select public.submit_job_for_qc((select id from t where k = 'job')) $$, 'It goes to QC');
select lives_ok($$ select public.record_qc_inspection((select id from t where k = 'job'), 1, 0, 0, '{}', null, null,
    tests.loc('Finished goods / showroom'), current_date, gen_random_uuid()) $$, 'and passes');
reset role;
select is(tests.reserved_for((select id from t where k = 'o')), 1::numeric, 'The finished dress is kept for this customer');
select is(tests.piece_on_hand((select id from t where k = 'o')), 1::numeric, '... and is in finished goods');

-- The front office dispatches the order once it is paid.
insert into public.payments (business_id, order_id, amount_minor, method)
  values ('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'o'), 3000000, 'cash');
select tests.login('a0000000-0000-0000-0000-000000000002');
select public.dispatch_order((select id from t where k = 'o'), tests.loc('Finished goods / showroom'), current_date, null, null,
  (select jsonb_agg(jsonb_build_object('item', id, 'qty', quantity)) from public.order_items where order_id = (select id from t where k = 'o')),
  gen_random_uuid());
reset role;
select is(tests.piece_on_hand((select id from t where k = 'o')), 0::numeric, 'Dispatch takes the dress out of stock');
select results_eq($$ select fulfilment_stage::text from public.orders where id = (select id from t where k = 'o') $$,
  array['dispatched'], 'and the order is dispatched');

-- Made outside the job (the job was cancelled): the order can still go out, with nothing taken from stock.
select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'o2', public.create_order('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  jsonb_build_array(jsonb_build_object('description', 'Agbada', 'quantity', 1, 'unit_price_minor', 4000000, 'item_type', 'made_to_order')),
  gen_random_uuid());
select public.confirm_order((select id from t where k = 'o2'));
reset role;
insert into t select 'job2', j.id from public.production_jobs j join public.order_items i on i.id = j.order_item_id
  where i.order_id = (select id from t where k = 'o2');
select tests.login('a0000000-0000-0000-0000-000000000003');
select lives_ok($$ select public.cancel_production_job((select id from t where k = 'job2'), 'Tailor made it at home') $$,
  'The production manager cancels the job');
reset role;
insert into public.payments (business_id, order_id, amount_minor, method)
  values ('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'o2'), 4000000, 'cash');
select tests.login('a0000000-0000-0000-0000-000000000002');
select lives_ok($$ select public.dispatch_order((select id from t where k = 'o2'), tests.loc('Finished goods / showroom'), current_date, null, null,
    (select jsonb_agg(jsonb_build_object('item', id, 'qty', quantity)) from public.order_items where order_id = (select id from t where k = 'o2')),
    gen_random_uuid()) $$, 'The order is still dispatched');
reset role;
select is((select count(*)::int from public.stock_movements where stock_item_id = tests.piece((select id from t where k = 'o2'))), 0,
  'with no stock movement for a piece that never went through QC');

select * from finish();
rollback;

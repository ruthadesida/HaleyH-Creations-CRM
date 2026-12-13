-- 2026-12-13: editing confirmed orders (0048), material prices on jobs (0049, 0052), repair photos and
-- measurements (0050), required stock prices (0051, 0053) and generated material codes (0052).
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(39);

grant usage on schema tests to authenticated;
create or replace function tests.loc(p_name text) returns uuid language sql stable security definer as $$
  select id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = p_name
$$;
create or replace function tests.jobs_of(p_order uuid) returns table (item uuid, planned numeric, status text) language sql stable security definer as $$
  select j.order_item_id, j.planned_qty, j.status from public.production_jobs j
  join public.order_items i on i.id = j.order_item_id where i.order_id = p_order
$$;
grant execute on all functions in schema tests to authenticated;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

select tests.login('a0000000-0000-0000-0000-000000000001');
update public.businesses set cutover_date = current_date - 5 where id = 'aaaaaaaa-0000-0000-0000-000000000000';
reset role;

------------------------------------------------------------------ Editing orders
select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'o', public.create_order('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  jsonb_build_array(jsonb_build_object('description', 'Kaftan', 'quantity', 2, 'unit_price_minor', 3000000, 'item_type', 'made_to_order')),
  gen_random_uuid());
select public.confirm_order((select id from t where k = 'o'));
insert into t select 'line1', id from public.order_items where order_id = (select id from t where k = 'o');
reset role;
select is((select planned from tests.jobs_of((select id from t where k = 'o'))), 2::numeric, 'Confirmed: a job for 2');

-- The direct route stays closed for a confirmed order.
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ update public.order_items set quantity = 3 where id = (select id from t where k = 'line1') $$,
  'P0001', null, 'Changing a confirmed item directly is still refused');
select lives_ok($$ select public.edit_order((select id from t where k = 'o'), jsonb_build_array(
    jsonb_build_object('id', (select id from t where k = 'line1'), 'description', 'Kaftan, long', 'quantity', 3, 'unit_price_minor', 3200000, 'item_type', 'made_to_order'),
    jsonb_build_object('description', 'Cap to match', 'quantity', 1, 'unit_price_minor', 500000, 'item_type', 'made_to_order')),
  current_date + 10, 100000, 0) $$, 'The front office edits the confirmed order');
reset role;
select results_eq($$ select quantity, unit_price_minor, description from public.order_items where id = (select id from t where k = 'line1') $$,
  $$ values (3, 3200000::bigint, 'Kaftan, long'::text) $$, 'The item changed');
select is((select planned from tests.jobs_of((select id from t where k = 'o')) where item = (select id from t where k = 'line1')), 3::numeric,
  'Its production job grew to 3');
select is((select count(*)::int from tests.jobs_of((select id from t where k = 'o'))), 2, 'The added item got its own job');
select results_eq($$ select total_minor, discount_minor from public.order_summaries where id = (select id from t where k = 'o') $$,
  $$ values (10000000::bigint, 100000::bigint) $$, 'The total follows: 3 × 32,000 + 5,000 − 1,000');
select is((select due_date from public.production_jobs where order_item_id = (select id from t where k = 'line1')), current_date + 10,
  'The job is due on the new promised date');
insert into t select 'line2', id from public.order_items where order_id = (select id from t where k = 'o') and id <> (select id from t where k = 'line1');
insert into t select 'job2', id from public.production_jobs where order_item_id = (select id from t where k = 'line2');

-- Removing the cap: its line goes, its unstarted job is cancelled and kept.
select tests.login('a0000000-0000-0000-0000-000000000002');
select lives_ok($$ select public.edit_order((select id from t where k = 'o'), jsonb_build_array(
    jsonb_build_object('id', (select id from t where k = 'line1'), 'description', 'Kaftan, long', 'quantity', 3, 'unit_price_minor', 3200000, 'item_type', 'made_to_order')),
  current_date + 10, 0, 0) $$, 'An item is removed');
select throws_ok($$ select public.edit_order((select id from t where k = 'o'), jsonb_build_array(
    jsonb_build_object('id', (select id from t where k = 'line1'), 'description', 'Kaftan', 'quantity', 1, 'unit_price_minor', 1000, 'item_type', 'made_to_order')),
  null, 5000, 0) $$, 'P0001', 'The discount cannot be more than the items total.', 'A discount over the items total is refused');
reset role;
select is((select count(*)::int from public.order_items where id = (select id from t where k = 'line2')), 0, 'The removed line is gone');
select results_eq($$ select status, order_item_id is null from public.production_jobs where id = (select id from t where k = 'job2') $$,
  $$ values ('cancelled'::text, true) $$, 'Its job is cancelled, kept, and no longer tied to the order');

-- Who may edit.
select tests.login('a0000000-0000-0000-0000-000000000003');
select throws_ok($$ select public.edit_order((select id from t where k = 'o'), '[{"description":"x","quantity":1,"unit_price_minor":1}]'::jsonb) $$,
  '42501', null, 'Production cannot edit orders');
reset role;
select tests.login('b0000000-0000-0000-0000-000000000001');
select throws_ok($$ select public.edit_order((select id from t where k = 'o'), '[{"description":"x","quantity":1,"unit_price_minor":1}]'::jsonb) $$,
  '42501', null, 'Another business cannot edit it');
reset role;

-- Once QC has passed something, that item can no longer be removed.
select tests.login('a0000000-0000-0000-0000-000000000003');
select public.submit_job_for_qc((select id from public.production_jobs where order_item_id = (select id from t where k = 'line1')));
select public.record_qc_inspection((select id from public.production_jobs where order_item_id = (select id from t where k = 'line1')),
  1, 0, 0, '{}', null, null, tests.loc('Finished goods / showroom'), current_date, gen_random_uuid());
reset role;
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.edit_order((select id from t where k = 'o'), jsonb_build_array(
    jsonb_build_object('description', 'Something else', 'quantity', 1, 'unit_price_minor', 1000, 'item_type', 'ready_made'))) $$,
  'P0001', null, 'An item already made cannot be removed');
select lives_ok($$ select public.cancel_order((select id from t where k = 'o'), 'Customer changed her mind') $$,
  'The order can still be cancelled');
select throws_ok($$ select public.edit_order((select id from t where k = 'o'), '[{"description":"x","quantity":1,"unit_price_minor":1}]'::jsonb) $$,
  'P0001', null, 'A cancelled order cannot be edited');
reset role;

------------------------------------------------------------------ Material codes and prices
select tests.login('a0000000-0000-0000-0000-000000000001');
with x as (insert into public.stock_items (business_id, kind, code, name, category, colour, base_unit, list_cost)
  values ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', '', 'Invisible zip 22 cm', 'Zips & fasteners', 'Black', 'pc', 25000) returning id) insert into t select 'zip1', id from x;
with x as (insert into public.stock_items (business_id, kind, name, category, colour, base_unit, list_cost)
  values ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'Metal zip 18 cm', 'Zips & fasteners', 'Gold', 'pc', 30000) returning id) insert into t select 'zip2', id from x;
with x as (insert into public.stock_items (business_id, kind, name, category, colour, base_unit, list_cost)
  values ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'Satin lining', 'Linings & interfacing', 'Ivory', 'm', 150000) returning id) insert into t select 'lining', id from x;
select results_eq($$ select code from public.stock_items where id in ((select id from t where k = 'zip1'), (select id from t where k = 'zip2'), (select id from t where k = 'lining')) order by code $$,
  array['LIN-001', 'ZIP-001', 'ZIP-002'], 'Codes are made from the category, numbered in turn');
select throws_ok($$ select list_cost from public.stock_items limit 1 $$, '42501', null, 'The entered price is not readable directly');
select is((select unit_cost from public.material_prices('aaaaaaaa-0000-0000-0000-000000000000') where stock_item_id = (select id from t where k = 'lining')),
  150000::numeric, 'The owner sees it as the starting price');

-- A job for a new order uses them.
reset role;
select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'o3', public.create_order('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  jsonb_build_array(jsonb_build_object('description', 'Gown', 'quantity', 2, 'unit_price_minor', 5000000, 'item_type', 'made_to_order')),
  gen_random_uuid());
select public.confirm_order((select id from t where k = 'o3'));
reset role;
insert into t select 'sj', j.id from public.production_jobs j join public.order_items i on i.id = j.order_item_id
  where i.order_id = (select id from t where k = 'o3');
select tests.login('a0000000-0000-0000-0000-000000000001');
select public.set_job_material((select id from t where k = 'sj'), (select id from t where k = 'lining'), 3, 'm');
select public.set_job_material((select id from t where k = 'sj'), (select id from t where k = 'zip1'), 2, 'pc');
select lives_ok($$ select public.set_job_material_price((select id from t where k = 'sj'), (select id from t where k = 'zip1'), 40000, 'pc') $$,
  'The owner prices a material for this job');
select results_eq($$ select source, planned_value from public.job_material_costs((select id from t where k = 'sj')) order by source $$,
  $$ values ('job'::text, 80000::numeric), ('list'::text, 450000::numeric) $$,
  'Job costs use the job price, else the material price: 2 × ₦400 and 3 m × ₦1,500');
reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
select throws_ok($$ select public.set_job_material_price((select id from t where k = 'sj'), (select id from t where k = 'zip1'), 1, '') $$,
  '42501', null, 'A production manager without cost access cannot price materials');
select is((select count(*)::int from public.job_material_costs((select id from t where k = 'sj'))), 0, '... nor see the job''s material costs');
select throws_ok($$ select * from public.job_material_prices $$, '42501', null, '... nor read the price table');
reset role;

------------------------------------------------------------------ Repair photos and measurements
select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'r', public.create_repair('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  'Lace gown', 'Take in at the waist', current_date, null, 1500000, null, null);
select lives_ok($$ insert into public.repair_measurements (repair_id, business_id, unit, sizes)
  values ((select id from t where k = 'r'), 'aaaaaaaa-0000-0000-0000-000000000000', 'in', '{"waist": 30}') $$, 'The front office records repair measurements');
select throws_ok($$ insert into public.repair_photos (business_id, repair_id, path)
  values ('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'r'), 'elsewhere/x.jpg') $$,
  '23514', null, 'A repair photo must sit in its own repair''s folder');
with x as (insert into public.repair_photos (business_id, repair_id, path)
  values ('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'r'),
    'aaaaaaaa-0000-0000-0000-000000000000/' || (select id from t where k = 'r') || '/a.jpg') returning id) insert into t select 'ph', id from x;
update public.repair_photos set archived_at = now() where id = (select id from t where k = 'ph');
select is((select archived_by from public.repair_photos where id = (select id from t where k = 'ph')),
  'a0000000-0000-0000-0000-000000000002'::uuid, 'Removing a repair photo is stamped with who did it');
select throws_ok($$ update public.repair_photos set archived_at = null where id = (select id from t where k = 'ph') $$,
  'P0001', 'A removed photo stays removed.', 'and a removed photo stays removed');
reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
select is((select (sizes ->> 'waist')::int from public.repair_measurements where repair_id = (select id from t where k = 'r')), 30,
  'Production sees the measurements of the repair it does');
update public.repair_measurements set sizes = '{}' where repair_id = (select id from t where k = 'r');
select is((select (sizes ->> 'waist')::int from public.repair_measurements where repair_id = (select id from t where k = 'r')), 30,
  'but cannot change them (the update changes nothing)');
reset role;
select tests.login('b0000000-0000-0000-0000-000000000001');
select is((select count(*)::int from public.repair_measurements), 0, 'Another business sees none');
reset role;

------------------------------------------------------------------ Required prices for stock
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select id from t where k = 'lining'), 'location_id', tests.loc('Raw material store'), 'quantity', '5', 'unit', 'm', 'unit_cost', '')) $$,
  'P0001', 'Enter what one unit cost the business.', 'Counting stock needs the cost');
with x as (insert into public.products (business_id, name, category, base_price_minor)
  values ('aaaaaaaa-0000-0000-0000-000000000000', 'Lace gown', 'clothing', 0) returning id) insert into t select 'p', id from x;
insert into public.product_variants (business_id, product_id, size, sku) values
  ('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'p'), '12', 'LG-12');
insert into t select 'fg', i.id from public.stock_items i join public.product_variants v on v.id = i.variant_id where v.sku = 'LG-12'
  and v.business_id = 'aaaaaaaa-0000-0000-0000-000000000000';
select ok((select id from t where k = 'fg') in (select public.unpriced_stock_items('aaaaaaaa-0000-0000-0000-000000000000')),
  'The unpriced gown is flagged on the stock-entry screen');
select throws_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select id from t where k = 'fg'), 'location_id', tests.loc('Finished goods / showroom'), 'quantity', '2', 'unit', 'pc', 'unit_cost', '2000000')) $$,
  'P0001', null, 'An unpriced product needs its selling price when counted');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select id from t where k = 'fg'), 'location_id', tests.loc('Finished goods / showroom'), 'quantity', '2', 'unit', 'pc',
    'unit_cost', '2000000', 'selling_price', '4500000')) $$, '... and with it, it is counted');
reset role;
select is((select price_minor from public.product_variants where sku = 'LG-12' and business_id = 'aaaaaaaa-0000-0000-0000-000000000000'),
  4500000::bigint, 'and the price is saved on the product');
select tests.login('a0000000-0000-0000-0000-000000000002');
with x as (insert into public.products (business_id, name, category, base_price_minor)
  values ('aaaaaaaa-0000-0000-0000-000000000000', 'Beaded clutch', 'bags', 0) returning id) insert into t select 'p2', id from x;
select lives_ok($$ select public.set_new_product_prices((select id from t where k = 'p2'), 4800000, 2000000) $$,
  'The front office gives a new product its selling and cost price');
select throws_ok($$ select public.set_new_product_prices((select id from t where k = 'p2'), 1, 1) $$,
  '42501', null, 'but cannot change prices afterwards (owners do)');
reset role;

select * from finish();
rollback;

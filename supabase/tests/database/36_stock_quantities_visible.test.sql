-- 2026-12-30: quantities production enters are recorded and visible (0056).
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(24);

create temp table t (k text primary key, id uuid);
grant all on t to authenticated;
-- No cutover date: the state the live business was in.
update public.businesses set cutover_date = null where id = 'aaaaaaaa-0000-0000-0000-000000000000';
insert into t select 'store', id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = 'Raw material store';
update public.memberships set can_view_costs = false
  where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and role = 'production_manager';
insert into t select 'pm', user_id from public.memberships
  where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and role = 'production_manager' and status = 'active' limit 1;

select tests.login((select id from t where k = 'pm'));
with i as (
  insert into public.stock_items (business_id, kind, code, name, category, colour, specs, base_unit, list_cost) values
    ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'Q-FAB', 'Green fabric', 'Fabric', 'Green', '20 yards', 'm', 200000),
    ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'Q-LIN', 'White lining', 'Linings & interfacing', 'White', '4 rolls', 'm', 70000),
    ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'Q-NOP', 'Unpriced zip', 'Zips & fasteners', 'Red', null, 'm', null)
  returning id, code)
insert into t select code, id from i;

select is((select count(*) from public.materials_to_count('aaaaaaaa-0000-0000-0000-000000000000') where code like 'Q-%'), 3::bigint,
  'Materials with nothing recorded are listed to count');
select is((select has_price from public.materials_to_count('aaaaaaaa-0000-0000-0000-000000000000') where code = 'Q-NOP'), false,
  'It says which have no price');
select throws_ok($$ select public.record_stock_counts('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'store'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from t where k = 'Q-FAB'), 'quantity', '20', 'unit', 'yd'),
                    jsonb_build_object('item_id', (select id from t where k = 'Q-NOP'), 'quantity', '2', 'unit', 'pc'))) $$,
  'P0001', 'Unpriced zip has no price yet. Enter what one pc costs.', 'An item with no price needs one');
select is((select base_unit from public.stock_items where id = (select id from t where k = 'Q-FAB')), 'm', 'A refused save changes nothing');
select throws_ok($$ select public.record_stock_counts('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'store'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from t where k = 'Q-FAB'), 'quantity', '-1', 'unit', 'yd'))) $$,
  'P0001', 'Green fabric: Quantity must be a number greater than zero.', 'Problems name the item');

select lives_ok($$ insert into t select 'batch', public.record_stock_counts('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'store'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from t where k = 'Q-FAB'), 'quantity', '20', 'unit', 'yd'),
                    jsonb_build_object('item_id', (select id from t where k = 'Q-LIN'), 'quantity', '4', 'unit', 'roll'),
                    jsonb_build_object('item_id', (select id from t where k = 'Q-NOP'), 'quantity', '2', 'unit', 'pc', 'price', '12000'))) $$,
  'Production records many quantities with no cutover date set');
select is((select status from public.opening_batches where id = (select id from t where k = 'batch')), 'draft', 'The list is sent to an owner');
select is((select base_unit from public.stock_items where id = (select id from t where k = 'Q-LIN')), 'roll', 'An unused item takes the chosen unit');
select results_eq($$ select location, on_hand, waiting, unit from public.report_stock_by_location('aaaaaaaa-0000-0000-0000-000000000000') where code = 'Q-FAB' $$,
  $$ values ('Raw material store'::text, 0::numeric, 20::numeric, 'yd'::text) $$, 'The stock report shows what is waiting for approval');
select is((select count(*) from public.materials_to_count('aaaaaaaa-0000-0000-0000-000000000000') where code like 'Q-%'), 0::bigint,
  'Counted materials leave the list to count');
select throws_ok($$ select public.record_stock_counts('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'store'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from t where k = 'Q-FAB'), 'quantity', '5', 'unit', 'pc'))) $$,
  'P0001', 'Green fabric is counted in yd, which can''t be changed to pc now.', 'The unit is fixed once something is recorded in it');
select throws_ok($$ select public.post_opening_batch((select id from t where k = 'batch'), gen_random_uuid()) $$, '42501', null,
  'Production cannot approve its own list');
reset role;

select is((select cutover_date from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000000'), null, 'Counting does not set the cutover date');
select is((select list_cost from public.stock_items where id = (select id from t where k = 'Q-NOP')), 12000::numeric, 'The entered price is kept on the item');

select tests.login('a0000000-0000-0000-0000-000000000001');
select lives_ok($$ select public.post_opening_batch((select id from t where k = 'batch'), gen_random_uuid()) $$, 'An owner approves it');
select is((select cutover_date from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000000'),
  (now() at time zone 'Africa/Lagos')::date, 'The first approval sets the cutover date');
select results_eq($$ select on_hand, waiting, value from public.report_stock_by_location('aaaaaaaa-0000-0000-0000-000000000000') where code = 'Q-LIN' $$,
  $$ values (4::numeric, 0::numeric, 280000::numeric) $$, 'After approval it is on hand, at the item''s price');
reset role;

-- Products are saved whole or not at all
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.create_product('aaaaaaaa-0000-0000-0000-000000000000', 'Twice coded', 'clothing', null, 'ready_made',
  '[{"size":"10","colour":"Burgundy","sku":"TW-10-BURG"},{"size":"10","colour":"Burgundy lace","sku":"TW-10-BURG"}]', 4500000, 2000000) $$,
  '23505', null, 'Two sizes with one code are refused');
select is((select count(*) from public.products where name = 'Twice coded'), 0::bigint, 'A refused product leaves nothing behind');
select lives_ok($$ select public.create_product('aaaaaaaa-0000-0000-0000-000000000000', 'Once coded', 'clothing', null, 'ready_made',
  '[{"size":"10","colour":"Burgundy","sku":"ON-10-BURG"},{"size":"10","colour":"Burgundy lace","sku":"ON-10-BURG-2"}]', 4500000, 2000000) $$,
  'The front office adds a product with its first prices');
select is((select count(*) from public.product_variants v join public.products p on p.id = v.product_id
  where p.name = 'Once coded' and p.base_price_minor = 4500000 and v.price_minor = 4500000), 2::bigint, 'Every size is saved and priced');
reset role;

-- Other people
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ select * from public.materials_to_count('aaaaaaaa-0000-0000-0000-000000000000') $$, '42501', null, 'The front office cannot use it');
reset role;
select tests.login('b0000000-0000-0000-0000-000000000001');
select throws_ok($$ select * from public.materials_to_count('aaaaaaaa-0000-0000-0000-000000000000') $$, '42501', null, 'Another business cannot list the materials');
select throws_ok($$ select public.record_stock_counts('aaaaaaaa-0000-0000-0000-000000000000', (select id from t where k = 'store'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from t where k = 'Q-FAB'), 'quantity', '5', 'unit', 'yd'))) $$, '42501', null,
  'Another business cannot record counts');
reset role;
select * from finish();
rollback;

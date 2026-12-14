-- 2026-12-14: a custom piece (made for one customer's order) is not stock for sale (0055).
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(3);

create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

select tests.login('a0000000-0000-0000-0000-000000000001');
update public.businesses set cutover_date = current_date - 5 where id = 'aaaaaaaa-0000-0000-0000-000000000000';
reset role;

select tests.login('a0000000-0000-0000-0000-000000000002');
insert into t select 'o', public.create_order('aaaaaaaa-0000-0000-0000-000000000000', 'cccccccc-0000-0000-0000-00000000000a',
  jsonb_build_array(jsonb_build_object('description', 'Bridal gown, made to measure', 'quantity', 1, 'unit_price_minor', 9000000, 'item_type', 'made_to_order')),
  gen_random_uuid());
select public.confirm_order((select id from t where k = 'o'));
reset role;
insert into t select 'piece', s.id from public.stock_items s
  join public.order_items i on i.id = s.order_item_id where i.order_id = (select id from t where k = 'o');

select isnt((select id from t where k = 'piece'), null, 'Confirming a custom line gives production a piece to make');

select tests.login('a0000000-0000-0000-0000-000000000001');
select throws_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select id from t where k = 'piece'),
    'location_id', (select id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = 'Finished goods / showroom'),
    'quantity', '1', 'unit', 'pc', 'unit_cost', '100', 'selling_price', '9000000')) $$,
  'P0001', 'Bridal gown, made to measure was made for a customer''s order, so it isn''t counted as stock.',
  'A custom piece can''t be counted onto an opening stock list');
select throws_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', (select code from public.stock_items where id = (select id from t where k = 'piece')),
    'location_id', (select id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = 'Finished goods / showroom'),
    'quantity', '1', 'unit', 'pc', 'unit_cost', '100')) $$,
  'P0001', null, '... nor when named by its code');
reset role;

select * from finish();
rollback;

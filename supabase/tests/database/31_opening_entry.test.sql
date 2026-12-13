-- Opening stock entered item by item (migrations 0040, 0042): any staff member counts any kind of stock (so
-- nobody is blocked when a colleague is off); each list records who entered it; owners approve. Costs are
-- required (0051). Staff add products without a selling price; selling prices stay owners-only.
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(36);

grant usage on schema tests to authenticated;
create or replace function tests.loc(p_name text) returns uuid language sql stable as $$
  select id from public.locations where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and name = p_name
$$;
grant execute on all functions in schema tests to authenticated;

-- Setup: owner sets the cutover date and adds a priced product; production adds a material.
select tests.login('a0000000-0000-0000-0000-000000000001');
update public.businesses set cutover_date = current_date - 1 where id = 'aaaaaaaa-0000-0000-0000-000000000000';
insert into public.products (id, business_id, name, category, base_price_minor)
  values ('dddddddd-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', 'Test gown', 'clothing', 4500000);
insert into public.product_variants (id, business_id, product_id, size, sku, price_minor)
  values ('dddddddd-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-000000000000', 'dddddddd-0000-0000-0000-000000000001', 'M', 'GOWN-M', null);
reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
insert into public.stock_items (business_id, kind, code, name, base_unit) values
  ('aaaaaaaa-0000-0000-0000-000000000000', 'raw_material', 'THR-01', 'Black thread', 'pc');
reset role;

create temp table ids as select
  (select id from public.stock_items where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and code = 'THR-01') as thread,
  (select id from public.stock_items where variant_id = 'dddddddd-0000-0000-0000-0000000000a1') as gown;
grant select on ids to authenticated;
create temp table pm_line (id bigint, batch uuid);
grant select on pm_line to authenticated;

---------------------------------------------------------------------------
-- Production manager: materials, and finished goods too when needed
---------------------------------------------------------------------------
select tests.login('a0000000-0000-0000-0000-000000000003');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select thread from ids), 'location_id', tests.loc('Raw material store'), 'quantity', 40, 'unit', 'pc', 'unit_cost', 100)) $$,
  'The production manager adds a material (with its cost, required since 0051)');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'LIN-NEW', 'name', 'White lining', 'kind', 'raw_material', 'base_unit', 'm',
    'location_id', tests.loc('Raw material store'), 'quantity', 12, 'unit', 'yd', 'unit_cost', 150000)) $$,
  'and a new material with a cost');
select throws_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select thread from ids), 'location_id', tests.loc('Raw material store'), 'quantity', 5, 'unit', 'pc', 'unit_cost', 100)) $$,
  'P0001', 'Duplicate: this item and location appear more than once in the list.', 'The same item and place can''t be entered twice');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select gown from ids), 'location_id', tests.loc('Finished goods / showroom'), 'quantity', 2, 'unit', 'pc', 'unit_cost', 100)) $$,
  'The production manager can count finished goods when the front office is off');
select is((select count(*)::int from public.opening_batches where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' and status = 'entering'),
  1, 'All the lines went into one list');
select is((select array_agg(x order by x) from public.opening_lines_with_cost((select id from public.opening_batches where status = 'entering')) as t(x)),
  array[1, 2, 3], 'The list says which lines have a cost (all of them: the cost is required)');
reset role;
insert into pm_line select l.id, l.batch_id from public.opening_batch_lines l join public.opening_batches b on b.id = l.batch_id
  where b.created_by = 'a0000000-0000-0000-0000-000000000003' order by l.id limit 1;

---------------------------------------------------------------------------
-- Front office: materials and finished goods; own list only
---------------------------------------------------------------------------
select tests.login('a0000000-0000-0000-0000-000000000002');
select is((select count(*)::int from public.opening_batches), 0, 'The front office doesn''t see the production manager''s list');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select thread from ids), 'location_id', tests.loc('Production floor'), 'quantity', 5, 'unit', 'pc', 'unit_cost', 100)) $$,
  'The front office can count materials when the production manager is off');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'NEW-X', 'name', 'Something', 'kind', 'raw_material', 'base_unit', 'pc',
    'location_id', tests.loc('Raw material store'), 'quantity', 5, 'unit', 'pc', 'unit_cost', 100)) $$,
  'and add a new material');
select throws_like($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'item_id', (select gown from ids), 'location_id', tests.loc('Finished goods / showroom'), 'quantity', 3, 'unit', 'pc', 'unit_cost', 100)) $$,
  'This item at this place is already counted on list OB-%', 'Nobody counts the same item and place on two open lists');
select throws_like($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'THR-01', 'location_id', tests.loc('Raw material store'), 'quantity', 1, 'unit', 'pc', 'unit_cost', 100)) $$,
  'This item at this place is already counted on list OB-%', 'not even by giving the item code instead of picking it');
select throws_like($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'LIN-2', 'name', ' white LINING ', 'kind', 'raw_material', 'base_unit', 'm',
    'location_id', tests.loc('Production floor'), 'quantity', 3, 'unit', 'm', 'unit_cost', 100)) $$,
  '%is already on list OB-%', 'A new material already on a colleague''s open list can''t be created again');
select throws_like($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'THR-2', 'name', 'Black Thread', 'kind', 'raw_material', 'base_unit', 'pc',
    'location_id', tests.loc('Production floor'), 'quantity', 3, 'unit', 'pc', 'unit_cost', 100)) $$,
  'There is already an item called%', 'nor one already in the catalogue');
select throws_like($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'NEW-Y', 'name', 'something', 'kind', 'raw_material', 'base_unit', 'pc',
    'location_id', tests.loc('Production floor'), 'quantity', 3, 'unit', 'pc', 'unit_cost', 100)) $$,
  '%is already on your list%', 'nor twice on your own list under two codes');
select lives_ok($$ select public.add_opening_entry('aaaaaaaa-0000-0000-0000-000000000000', jsonb_build_object(
    'code', 'NEW-X', 'name', 'Something', 'kind', 'raw_material', 'base_unit', 'pc',
    'location_id', tests.loc('Production floor'), 'quantity', 2, 'unit', 'pc', 'unit_cost', 100)) $$,
  'The same new material at a second place on your own list is fine');
select is((select count(*)::int from public.opening_batches), 1, 'and sees its own list');
select throws_ok($$ select public.remove_opening_entry((select id from pm_line)) $$,
  '42501', 'You can only change your own list.', 'The front office can''t change someone else''s list');

-- An unpriced product: allowed; a priced one: owners only.
select lives_ok($$ insert into public.products (business_id, name, category) values ('aaaaaaaa-0000-0000-0000-000000000000', 'Unpriced bag', 'bags') $$,
  'The front office adds a product without a price');
select throws_ok($$ insert into public.products (business_id, name, category, base_price_minor) values ('aaaaaaaa-0000-0000-0000-000000000000', 'Priced bag', 'bags', 100000) $$,
  '42501', null, 'but can''t set a selling price');
select throws_ok($$ insert into public.product_variants (business_id, product_id, size, price_minor)
    values ('aaaaaaaa-0000-0000-0000-000000000000', 'dddddddd-0000-0000-0000-000000000001', 'L', 500000) $$,
  '42501', null, 'not on a size either');
select lives_ok($$ insert into public.product_variants (business_id, product_id, size)
    values ('aaaaaaaa-0000-0000-0000-000000000000', 'dddddddd-0000-0000-0000-000000000001', 'L') $$,
  'A new size without a price is fine');
select is((select created_by from public.opening_batches), 'a0000000-0000-0000-0000-000000000002'::uuid,
  'The list records who entered it');
select is((select count(*)::int from public.products where name = 'Unpriced bag'), 1, 'The new product is listed');

---------------------------------------------------------------------------
-- Sending and approving
---------------------------------------------------------------------------
reset role;
select tests.login('a0000000-0000-0000-0000-000000000001');
select throws_ok($$ select public.post_opening_batch((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003'), gen_random_uuid()) $$,
  'P0001', null, 'A list still being entered can''t be posted');
select is((select count(*)::int from public.my_notifications('aaaaaaaa-0000-0000-0000-000000000000') where kind = 'opening_approve'),
  0, 'and doesn''t ask the owner for approval yet');

reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
select lives_ok($$ select public.submit_opening_batch((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003')) $$,
  'The production manager sends the list');
select throws_ok($$ select public.remove_opening_entry((select min(id) from public.opening_batch_lines)) $$,
  'P0001', null, 'A sent list can''t be changed');

reset role;
select tests.login('a0000000-0000-0000-0000-000000000001');
select is((select count(*)::int from public.my_notifications('aaaaaaaa-0000-0000-0000-000000000000') where kind = 'opening_approve'),
  1, 'The owner is asked to approve it');
select is((select count(*)::int from public.opening_batch_problems((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003'))),
  0, 'The owner sees no problem lines');
select lives_ok($$ select public.return_opening_batch((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003')) $$,
  'The owner can send a list back to fix');
reset role;
select tests.login('a0000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.return_opening_batch((select batch from pm_line)) $$, '42501', null,
  'Only an owner can send a list back');
select throws_ok($$ select * from public.opening_batch_problems((select batch from pm_line)) $$, '42501', null,
  'and other staff can''t read someone else''s list through the problem check');
reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
select lives_ok($$ select public.remove_opening_entry((select id from pm_line)) $$, 'The author can fix a returned list');
select lives_ok($$ select public.submit_opening_batch((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003')) $$,
  'and send it again');
reset role;
select tests.login('a0000000-0000-0000-0000-000000000001');
select lives_ok($$ select public.post_opening_batch((select id from public.opening_batches where created_by = 'a0000000-0000-0000-0000-000000000003'), gen_random_uuid()) $$,
  'The owner approves it');
reset role;
select results_eq($$ select s.code, sum(m.quantity), bool_or(s.cost_missing)
    from public.stock_movements m join public.stock_items s on s.id = m.stock_item_id
    where m.business_id = 'aaaaaaaa-0000-0000-0000-000000000000' group by s.code order by s.code $$,
  $$ values ('GOWN-M'::text, 2::numeric, false), ('LIN-NEW', 10.9728, false) $$,
  'The stock is on hand (the removed thread line isn''t), with its costs');

select * from finish();
rollback;

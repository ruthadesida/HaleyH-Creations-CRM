-- Order photos and measurements (migration 0041): the office adds them; production sees them only for
-- orders it has a job for; other businesses see nothing; photos are archived, never deleted.
begin;
create extension if not exists pgtap with schema extensions;
\ir ../shared/fixtures.psql

select plan(20);

-- A second order in business A with no production job.
reset role;
insert into public.orders (id, business_id, customer_id)
  select 'eeeeeeee-0000-0000-0000-000000000002', business_id, customer_id from public.orders
  where business_id = 'aaaaaaaa-0000-0000-0000-000000000000' limit 1;
create temp table o as select
  (select oi.order_id from public.production_jobs j join public.order_items oi on oi.id = j.order_item_id
   where j.business_id = 'aaaaaaaa-0000-0000-0000-000000000000' limit 1) as with_job,
  'eeeeeeee-0000-0000-0000-000000000002'::uuid as no_job;
grant select on o to authenticated;

-- Front office
select tests.login('a0000000-0000-0000-0000-000000000002');
select lives_ok($$ insert into storage.objects (bucket_id, name)
    values ('order-photos', 'aaaaaaaa-0000-0000-0000-000000000000/' || (select with_job from o) || '/dress.jpg') $$,
  'The front office uploads a photo into the order''s folder');
select lives_ok($$ insert into public.order_photos (business_id, order_id, path, caption)
    values ('aaaaaaaa-0000-0000-0000-000000000000', (select with_job from o),
            'aaaaaaaa-0000-0000-0000-000000000000/' || (select with_job from o) || '/dress.jpg', 'Front view') $$,
  'and records it on the order');
select throws_ok($$ insert into public.order_photos (business_id, order_id, path)
    values ('aaaaaaaa-0000-0000-0000-000000000000', (select with_job from o),
            'aaaaaaaa-0000-0000-0000-000000000000/' || (select no_job from o) || '/x.jpg') $$,
  '23514', null, 'A photo can''t point into another order''s folder');
select throws_ok($$ insert into storage.objects (bucket_id, name)
    values ('order-photos', 'bbbbbbbb-0000-0000-0000-000000000000/' || (select with_job from o) || '/x.jpg') $$,
  '42501', null, 'or be uploaded into another business''s folder');
select lives_ok($$ insert into public.order_measurements (order_id, business_id, unit, sizes, notes)
    values ((select with_job from o), 'aaaaaaaa-0000-0000-0000-000000000000', 'in', '{"bust": 36, "waist": 30.5, "full_length": 58}', 'Likes it loose') $$,
  'The front office fills in the measurements');
select throws_ok($$ insert into public.order_measurements (order_id, business_id, sizes)
    values ((select no_job from o), 'aaaaaaaa-0000-0000-0000-000000000000', '{"bust": "thirty"}') $$,
  '23514', null, 'Measurements must be numbers');
select throws_ok($$ insert into public.order_measurements (order_id, business_id, sizes)
    values ((select no_job from o), 'aaaaaaaa-0000-0000-0000-000000000000', '{"bust": -2}') $$,
  '23514', null, 'greater than zero');
select lives_ok($$ insert into public.order_measurements (order_id, business_id, sizes)
    values ((select no_job from o), 'aaaaaaaa-0000-0000-0000-000000000000', '{"hip": 40}') $$,
  'An order without a job can have measurements too');
insert into public.order_photos (business_id, order_id, path, archived_at, archived_by)
  values ('aaaaaaaa-0000-0000-0000-000000000000', (select with_job from o),
          'aaaaaaaa-0000-0000-0000-000000000000/' || (select with_job from o) || '/back.jpg', now(), 'a0000000-0000-0000-0000-000000000001');
select is((select archived_at from public.order_photos where path like '%/back.jpg'), null, 'A new photo can''t start out removed');
select throws_ok($$ delete from public.order_photos $$, '42501', null, 'Photos are never deleted');
-- Claims the owner did it: the database records who really did.
update public.order_photos set archived_at = now() - interval '1 day', archived_by = 'a0000000-0000-0000-0000-000000000001';
select is((select count(*)::int from public.order_photos where archived_at is not null), 2, 'They are archived instead');
select is((select archived_by from public.order_photos limit 1), 'a0000000-0000-0000-0000-000000000002'::uuid, 'stamped with who removed it');
select throws_ok($$ update public.order_photos set archived_at = null $$, 'P0001', 'A removed photo stays removed.',
  'and a removed photo can''t be brought back by editing it');
reset role;
select ok((select count(*) from public.audit_log where table_name = 'order_photos') >= 2
       and (select count(*) from public.audit_log where table_name = 'order_measurements') >= 2,
  'Photos and measurements are in the audit trail');
select tests.login('a0000000-0000-0000-0000-000000000002');

-- Production
reset role;
select tests.login('a0000000-0000-0000-0000-000000000003');
select is((select count(*)::int from public.order_measurements), 1, 'Production sees measurements only for orders it has a job for');
select is((select count(*)::int from storage.objects where bucket_id = 'order-photos'), 1, 'and those orders'' photos');
select is((select order_id from public.job_order_reference((select id from public.production_jobs limit 1))), (select with_job from o),
  'A job says which order it is for');
select throws_ok($$ insert into public.order_measurements (order_id, business_id, sizes)
    values ((select with_job from o), 'aaaaaaaa-0000-0000-0000-000000000000', '{"bust": 30}')
    on conflict (order_id) do update set sizes = excluded.sizes $$,
  '42501', null, 'Production can''t change them');

-- Another business
reset role;
select tests.login('b0000000-0000-0000-0000-000000000001');
select is((select count(*)::int from public.order_measurements) + (select count(*)::int from public.order_photos), 0,
  'Another business sees no measurements or photos');
select is((select count(*)::int from storage.objects where bucket_id = 'order-photos'), 0, 'and no photo files');

select * from finish();
rollback;

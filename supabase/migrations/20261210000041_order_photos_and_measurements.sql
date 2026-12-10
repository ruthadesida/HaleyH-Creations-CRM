-- Orders: pictures of the dress or item the customer wants, and their measurements (owner request 2026-12-10).
--   * The front office and owners add and remove (archive) photos and fill in the measurement sheet.
--   * Production sees the photos and measurements of orders it has a job for (to make the item), and nothing
--     else about the order: no customer contact details, prices or payments.
-- Photos live in a private bucket under <business id>/<order id>/<file>; they are never deleted, only archived.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('order-photos', 'order-photos', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

-- Production may see an order's photos and measurements only while it has a job for one of its items.
create or replace function app.production_sees_order(p_order uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.order_items oi join public.production_jobs j on j.order_item_id = oi.id
    where oi.order_id = p_order and app.is_production(oi.business_id))
$$;
grant execute on function app.production_sees_order(uuid) to authenticated;

-------------------------------------------------------------------------------
-- Photos
-------------------------------------------------------------------------------
create table public.order_photos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  order_id uuid not null,
  path text not null unique check (char_length(path) <= 300),
  caption text check (char_length(caption) <= 200),
  uploaded_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid references auth.users (id),
  unique (business_id, id),
  foreign key (business_id, order_id) references public.orders (business_id, id),
  -- A photo row can only point into its own order's folder.
  check (split_part(path, '/', 1) = business_id::text and split_part(path, '/', 2) = order_id::text)
);
create index order_photos_order_idx on public.order_photos (business_id, order_id) where archived_at is null;

alter table public.order_photos enable row level security;
revoke all on public.order_photos from anon;
revoke update, delete on public.order_photos from authenticated;
grant update (caption, archived_at, archived_by) on public.order_photos to authenticated;

create policy "office reads order photos" on public.order_photos
  for select to authenticated using (app.is_office(business_id) or app.production_sees_order(order_id));
create policy "office adds order photos" on public.order_photos
  for insert to authenticated with check (app.is_office(business_id) and uploaded_by = (select auth.uid()));
create policy "office updates order photos" on public.order_photos
  for update to authenticated using (app.is_office(business_id)) with check (app.is_office(business_id));

create policy "office uploads order photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'order-photos' and app.is_office(app.uuid_or_null((storage.foldername(name))[1]))
    and exists (select 1 from public.orders o where o.id = app.uuid_or_null((storage.foldername(name))[2])
                and o.business_id = app.uuid_or_null((storage.foldername(name))[1])));
create policy "staff read order photos" on storage.objects for select to authenticated
  using (bucket_id = 'order-photos' and (
    app.is_office(app.uuid_or_null((storage.foldername(name))[1]))
    or app.production_sees_order(app.uuid_or_null((storage.foldername(name))[2]))));

-------------------------------------------------------------------------------
-- Measurements: one sheet per order, in cm or inches
-------------------------------------------------------------------------------
-- {"bust": 36, "waist": 30, ...}: up to 40 named numbers between 0 and 1000.
create or replace function app.valid_measurements(p jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'object'
    and (select count(*) from jsonb_object_keys(p)) <= 40
    and not exists (
      select 1 from jsonb_each(p) e
      where char_length(e.key) not between 1 and 40
         or case when jsonb_typeof(e.value) <> 'number' then true
                 else (e.value)::numeric <= 0 or (e.value)::numeric >= 1000 end)
$$;

create table public.order_measurements (
  order_id uuid primary key,
  business_id uuid not null references public.businesses (id) on delete cascade,
  unit public.measurement_unit not null default 'in',
  sizes jsonb not null default '{}'::jsonb check (app.valid_measurements(sizes)),
  notes text check (char_length(notes) <= 1000),
  updated_by uuid not null default auth.uid() references auth.users (id),
  updated_at timestamptz not null default now(),
  unique (business_id, order_id),
  foreign key (business_id, order_id) references public.orders (business_id, id)
);

create or replace function app.touch_order_measurements()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  return new;
end;
$$;
create trigger order_measurements_touch before insert or update on public.order_measurements
  for each row execute function app.touch_order_measurements();

alter table public.order_measurements enable row level security;
revoke all on public.order_measurements from anon;
revoke delete on public.order_measurements from authenticated;

create policy "staff read order measurements" on public.order_measurements
  for select to authenticated using (app.is_office(business_id) or app.production_sees_order(order_id));
create policy "office adds order measurements" on public.order_measurements
  for insert to authenticated with check (app.is_office(business_id));
create policy "office updates order measurements" on public.order_measurements
  for update to authenticated using (app.is_office(business_id)) with check (app.is_office(business_id));

-------------------------------------------------------------------------------
-- What production sees for a job: the order's photos and measurements, nothing else
-------------------------------------------------------------------------------
create or replace function public.job_order_reference(p_job uuid)
returns table (order_id uuid, order_number text)
language sql stable security definer set search_path = '' as $$
  select o.id, o.order_number
  from public.production_jobs j
  join public.order_items oi on oi.id = j.order_item_id
  join public.orders o on o.id = oi.order_id
  where j.id = p_job and (app.is_production(j.business_id) or app.is_office(j.business_id))
$$;
revoke all on function public.job_order_reference(uuid) from public, anon;
grant execute on function public.job_order_reference(uuid) to authenticated;
comment on function public.job_order_reference is 'Intentional SECURITY DEFINER: only the order id and number behind a job, for its photos and measurements.';

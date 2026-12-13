-- 2026-12-13 (owner request): repairs get photos and measurements, like orders. Same rules: private storage,
-- the front office adds and edits, production (who does the repair) can see them, photos are archived not deleted.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('repair-photos', 'repair-photos', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

create table public.repair_photos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  repair_id uuid not null,
  path text not null unique check (char_length(path) <= 300),
  caption text check (char_length(caption) <= 200),
  uploaded_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid references auth.users (id),
  unique (business_id, id),
  foreign key (business_id, repair_id) references public.repairs (business_id, id),
  -- A photo row can only point into its own repair's folder.
  check (split_part(path, '/', 1) = business_id::text and split_part(path, '/', 2) = repair_id::text)
);
create index repair_photos_repair_idx on public.repair_photos (business_id, repair_id) where archived_at is null;

alter table public.repair_photos enable row level security;
revoke all on public.repair_photos from anon;
revoke update, delete on public.repair_photos from authenticated;
grant update (caption, archived_at, archived_by) on public.repair_photos to authenticated;

create policy "staff read repair photos" on public.repair_photos
  for select to authenticated using (app.is_office(business_id) or app.is_production(business_id));
create policy "office adds repair photos" on public.repair_photos
  for insert to authenticated with check (app.is_office(business_id) and uploaded_by = (select auth.uid()));
create policy "office updates repair photos" on public.repair_photos
  for update to authenticated using (app.is_office(business_id)) with check (app.is_office(business_id));
create trigger audit_repair_photos after insert or update on public.repair_photos
  for each row execute function app.write_audit();

create policy "office uploads repair photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'repair-photos' and app.is_office(app.uuid_or_null((storage.foldername(name))[1]))
    and exists (select 1 from public.repairs r where r.id = app.uuid_or_null((storage.foldername(name))[2])
                and r.business_id = app.uuid_or_null((storage.foldername(name))[1])));
create policy "staff read repair photos" on storage.objects for select to authenticated
  using (bucket_id = 'repair-photos' and (
    app.is_office(app.uuid_or_null((storage.foldername(name))[1]))
    or app.is_production(app.uuid_or_null((storage.foldername(name))[1]))));

create table public.repair_measurements (
  repair_id uuid primary key,
  business_id uuid not null references public.businesses (id) on delete cascade,
  unit public.measurement_unit not null default 'in',
  sizes jsonb not null default '{}'::jsonb check (app.valid_measurements(sizes)),
  notes text check (char_length(notes) <= 1000),
  updated_by uuid not null default auth.uid() references auth.users (id),
  updated_at timestamptz not null default now(),
  unique (business_id, repair_id),
  foreign key (business_id, repair_id) references public.repairs (business_id, id)
);
create trigger repair_measurements_touch before insert or update on public.repair_measurements
  for each row execute function app.touch_order_measurements();

alter table public.repair_measurements enable row level security;
revoke all on public.repair_measurements from anon;
revoke delete on public.repair_measurements from authenticated;

create policy "staff read repair measurements" on public.repair_measurements
  for select to authenticated using (app.is_office(business_id) or app.is_production(business_id));
create policy "office adds repair measurements" on public.repair_measurements
  for insert to authenticated with check (app.is_office(business_id));
create policy "office updates repair measurements" on public.repair_measurements
  for update to authenticated using (app.is_office(business_id)) with check (app.is_office(business_id));

create or replace function app.write_audit_repair_measurements()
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
  values (new.business_id, tg_table_name, new.repair_id, lower(tg_op), (select auth.uid()),
          case when tg_op = 'UPDATE' then to_jsonb(old) end, to_jsonb(new));
  return new;
end;
$fn$;
revoke all on function app.write_audit_repair_measurements() from public, anon, authenticated;
create trigger audit_repair_measurements after insert or update on public.repair_measurements
  for each row execute function app.write_audit_repair_measurements();

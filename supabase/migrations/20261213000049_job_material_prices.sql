-- 2026-12-13 (owner request): see what each produced item costs. When materials are added to a production job,
-- the price of each can be entered (or is filled in from what the material cost when it came in), and the job
-- shows an estimated cost: planned materials at those prices + labour + other costs, and per item.
--
-- These are estimates for pricing decisions. The stock ledger is unchanged: materials are still valued at their
-- moving average cost when issued, and a finished piece goes into stock at its actual job cost.
-- Only people who may see costs (owners, and production managers an owner allowed) can read or set them.

create table public.job_material_prices (
  business_id uuid not null,
  job_id uuid not null,
  stock_item_id uuid not null,
  -- Kobo per base unit of the material.
  unit_cost numeric(20, 6) not null check (unit_cost >= 0),
  updated_by uuid references auth.users (id),
  updated_at timestamptz not null default now(),
  primary key (job_id, stock_item_id),
  foreign key (business_id, job_id) references public.production_jobs (business_id, id),
  foreign key (business_id, stock_item_id) references public.stock_items (business_id, id)
);
alter table public.job_material_prices enable row level security;
revoke all on public.job_material_prices from anon, authenticated;

-- Audit rows need an id; key them by the job.
create or replace function app.write_audit_job_material_prices()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  r record;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  insert into public.audit_log (business_id, table_name, record_id, action, actor, old_data, new_data)
  values (r.business_id, tg_table_name, r.job_id, lower(tg_op), (select auth.uid()),
          case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return r;
end;
$fn$;
create trigger audit_job_material_prices after insert or update or delete on public.job_material_prices
  for each row execute function app.write_audit_job_material_prices();

-- Price for one material on a job, per the unit given (e.g. ₦1,500 per yard). Null clears it.
create or replace function public.set_job_material_price(p_job uuid, p_item uuid, p_price_minor numeric, p_unit text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.production_jobs;
  v_item public.stock_items;
  v_factor numeric;
begin
  select * into j from public.production_jobs where id = p_job;
  if j.id is null or not app.can_view_costs(j.business_id) then
    raise exception 'Only an owner (or a production manager allowed to see costs) can price materials.' using errcode = '42501';
  end if;
  select * into v_item from public.stock_items where id = p_item and business_id = j.business_id;
  if v_item.id is null or v_item.kind = 'finished_good' then
    raise exception 'Choose a material or packaging item.' using errcode = 'P0001';
  end if;
  if p_price_minor is null then
    delete from public.job_material_prices where job_id = p_job and stock_item_id = p_item;
    return;
  end if;
  if p_price_minor < 0 or p_price_minor > 100000000000 then
    raise exception 'Enter the price in naira, like 1500.' using errcode = 'P0001';
  end if;
  v_factor := app.item_unit_factor(v_item, coalesce(nullif(btrim(p_unit), ''), v_item.base_unit));
  insert into public.job_material_prices (business_id, job_id, stock_item_id, unit_cost, updated_by)
  values (j.business_id, p_job, p_item, round(p_price_minor / v_factor, 6), (select auth.uid()))
  on conflict (job_id, stock_item_id) do update
    set unit_cost = excluded.unit_cost, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

-- The price to start from for each material: what it cost when it came in (moving average), or else the
-- price last entered on a job. Kobo per base unit; null when unknown.
create or replace function public.material_prices(p_business_id uuid)
returns table (stock_item_id uuid, unit_cost numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select i.id, coalesce(nullif(i.avg_cost, 0),
    (select p.unit_cost from public.job_material_prices p where p.stock_item_id = i.id order by p.updated_at desc limit 1))
  from public.stock_items i
  where i.business_id = p_business_id and i.kind <> 'finished_good' and i.archived_at is null and app.can_view_costs(p_business_id)
$$;

-- Each planned material on a job with its price and planned value (kobo). source: 'job' (entered for this job),
-- 'average' (what it cost when it came in), 'last' (last price entered on a job) or 'none'.
create or replace function public.job_material_costs(p_job uuid)
returns table (stock_item_id uuid, unit_cost numeric, source text, planned_value numeric)
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select jm.stock_item_id, jm.planned_qty_base,
      jp.unit_cost as job_price,
      nullif(i.avg_cost, 0) as avg_price,
      (select p.unit_cost from public.job_material_prices p where p.stock_item_id = jm.stock_item_id order by p.updated_at desc limit 1) as last_price
    from public.job_materials jm
    join public.production_jobs j on j.id = jm.job_id
    join public.stock_items i on i.id = jm.stock_item_id
    left join public.job_material_prices jp on jp.job_id = jm.job_id and jp.stock_item_id = jm.stock_item_id
    where jm.job_id = p_job and app.can_view_costs(j.business_id)
  )
  select stock_item_id, coalesce(job_price, avg_price, last_price),
    case when job_price is not null then 'job' when avg_price is not null then 'average' when last_price is not null then 'last' else 'none' end,
    round(planned_qty_base * coalesce(job_price, avg_price, last_price, 0), 2)
  from m
$$;

revoke all on function public.set_job_material_price(uuid, uuid, numeric, text) from public, anon;
revoke all on function public.material_prices(uuid) from public, anon;
revoke all on function public.job_material_costs(uuid) from public, anon;
grant execute on function public.set_job_material_price(uuid, uuid, numeric, text) to authenticated;
grant execute on function public.material_prices(uuid) to authenticated;
grant execute on function public.job_material_costs(uuid) to authenticated;
revoke all on function app.write_audit_job_material_prices() from public, anon, authenticated;

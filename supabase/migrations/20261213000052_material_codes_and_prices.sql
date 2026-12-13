-- 2026-12-13 (owner request): adding a material.
--   * The code is generated from the category: FAB-001, LIN-001, ZIP-001… (the next free number per prefix).
--   * Category and colour are required (checked in the app; older items without them are asked on next edit).
--   * The price is required: what the business pays per base unit (list_cost, kobo). It is the starting price for
--     job costing until the material has a real moving-average cost from goods received or opening stock.
--     Write-only for staff who may add materials; read through material_prices() by those who may see costs.

alter table public.stock_items add column list_cost numeric(20, 6) check (list_cost >= 0);
comment on column public.stock_items.list_cost is 'Entered price per base unit (kobo). An estimate for costing; the ledger uses avg_cost.';
grant insert (list_cost) on public.stock_items to authenticated;
grant update (list_cost) on public.stock_items to authenticated;

-- The code prefix for each material category (the app offers the same list).
create or replace function app.material_category_prefix(p_category text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case lower(btrim(coalesce(p_category, '')))
    when 'fabric' then 'FAB'
    when 'linings & interfacing' then 'LIN'
    when 'zips & fasteners' then 'ZIP'
    when 'threads' then 'THR'
    when 'trims & embellishments' then 'TRM'
    when 'elastic, tapes & cords' then 'ELA'
    when 'padding & foam' then 'PAD'
    when 'leather & shoe materials' then 'SHO'
    when 'bag hardware' then 'BAG'
    when 'bags & boxes' then 'PKG'
    when 'labels & tags' then 'LBL'
    when 'wrapping & fillers' then 'WRP'
    else 'MAT'
  end
$$;

create or replace function app.next_material_code(p_business uuid, p_category text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prefix text := app.material_category_prefix(p_category);
  v_n integer;
begin
  -- One at a time per business and prefix, so two people adding at once get different numbers.
  perform pg_advisory_xact_lock(hashtextextended(p_business::text || ':' || v_prefix, 0));
  select coalesce(max(substring(code from '^' || v_prefix || '-(\d+)$')::integer), 0) + 1 into v_n
    from public.stock_items where business_id = p_business and code ~ ('^' || v_prefix || '-\d+$');
  return v_prefix || '-' || lpad(v_n::text, 3, '0');
end;
$$;
revoke all on function app.next_material_code(uuid, text) from public, anon, authenticated;

create or replace function app.fill_material_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind <> 'finished_good' and coalesce(btrim(new.code), '') = '' then
    new.code := app.next_material_code(new.business_id, new.category);
  end if;
  return new;
end;
$$;
revoke all on function app.fill_material_code() from public, anon, authenticated;
create trigger stock_items_fill_code before insert on public.stock_items
  for each row execute function app.fill_material_code();

-- Starting prices: the moving average from real stock, else the entered price, else the last job price.
create or replace function public.material_prices(p_business_id uuid)
returns table (stock_item_id uuid, unit_cost numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select i.id, coalesce(nullif(i.avg_cost, 0), i.list_cost,
    (select p.unit_cost from public.job_material_prices p where p.stock_item_id = i.id order by p.updated_at desc limit 1))
  from public.stock_items i
  where i.business_id = p_business_id and i.kind <> 'finished_good' and i.archived_at is null and app.can_view_costs(p_business_id)
$$;

-- source: 'job' (entered for this job), 'average' (from stock received), 'list' (the material's price),
-- 'last' (last price entered on a job) or 'none'.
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
      i.list_cost as list_price,
      (select p.unit_cost from public.job_material_prices p where p.stock_item_id = jm.stock_item_id order by p.updated_at desc limit 1) as last_price
    from public.job_materials jm
    join public.production_jobs j on j.id = jm.job_id
    join public.stock_items i on i.id = jm.stock_item_id
    left join public.job_material_prices jp on jp.job_id = jm.job_id and jp.stock_item_id = jm.stock_item_id
    where jm.job_id = p_job and app.can_view_costs(j.business_id)
  )
  select stock_item_id, coalesce(job_price, avg_price, list_price, last_price),
    case when job_price is not null then 'job' when avg_price is not null then 'average'
         when list_price is not null then 'list' when last_price is not null then 'last' else 'none' end,
    round(planned_qty_base * coalesce(job_price, avg_price, list_price, last_price, 0), 2)
  from m
$$;

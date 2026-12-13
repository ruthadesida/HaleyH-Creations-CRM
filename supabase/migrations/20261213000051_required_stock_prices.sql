-- 2026-12-13 (owner decision): for what is already in store, the cost and the selling price are both required.
--   * Stock entered item by item (Stock → Opening → Add): the cost per unit is required for every item, and a
--     product (finished good) also needs its selling price. If the product has no selling price yet, the person
--     entering the stock gives it; an existing price is never changed from here (owners change prices).
--   * A new product is created with its selling price and cost price (set_new_product_prices), whoever adds it.
--     After that, prices stay owner-only, as before.

-- The existing entry function becomes the inner step; the public one checks prices first.
alter function public.add_opening_entry(uuid, jsonb) set schema app;
revoke all on function app.add_opening_entry(uuid, jsonb) from public, anon, authenticated;

-- A finished good's selling price: its own price, else its product's base price (0 = not priced).
create or replace function app.stock_item_selling_price(p_item uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(v.price_minor, 0), nullif(p.base_price_minor, 0))
  from public.stock_items i
  join public.product_variants v on v.id = i.variant_id
  join public.products p on p.id = v.product_id
  where i.id = p_item
$$;
revoke all on function app.stock_item_selling_price(uuid) from public, anon, authenticated;

create or replace function public.add_opening_entry(p_business_id uuid, p_line jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.stock_items;
  v_price bigint;
begin
  if not app.can_prepare_opening(p_business_id) then
    raise exception 'Only an owner, the production manager or the front office can prepare opening stock.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_line) is distinct from 'object' then
    raise exception 'Fill in the item.' using errcode = 'P0001';
  end if;
  if coalesce(btrim(p_line ->> 'unit_cost'), '') = '' then
    raise exception 'Enter what one unit cost the business.' using errcode = 'P0001';
  end if;
  if nullif(btrim(p_line ->> 'item_id'), '') is not null then
    select * into v_item from public.stock_items
      where id = (p_line ->> 'item_id')::uuid and business_id = p_business_id;
    if v_item.kind = 'finished_good' and v_item.variant_id is not null and app.stock_item_selling_price(v_item.id) is null then
      v_price := nullif(btrim(p_line ->> 'selling_price'), '')::bigint;
      if v_price is null or v_price <= 0 then
        raise exception '% has no selling price yet. Enter what it sells for.', v_item.name using errcode = 'P0001';
      end if;
      if v_price > 100000000000 then
        raise exception 'Enter the selling price in naira, like 45000.' using errcode = 'P0001';
      end if;
      -- First price only: the product had none, so this doesn't override an owner's price.
      update public.product_variants set price_minor = v_price where id = v_item.variant_id;
    end if;
  end if;
  return app.add_opening_entry(p_business_id, p_line - 'selling_price');
end;
$$;
revoke all on function public.add_opening_entry(uuid, jsonb) from public, anon;
grant execute on function public.add_opening_entry(uuid, jsonb) to authenticated;
comment on function public.add_opening_entry is
  'Intentional SECURITY DEFINER: role check inside; requires the cost, and a selling price for an unpriced product.';

-- The selling price and cost price of a product just added (any staff who may add products). Only while the
-- product has no prices; afterwards owners change them.
create or replace function public.set_new_product_prices(p_product uuid, p_price_minor bigint, p_cost_minor bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.products;
begin
  select * into p from public.products where id = p_product for update;
  if p.id is null or not app.can_prepare_opening(p.business_id) then
    raise exception 'You can''t price this product.' using errcode = '42501';
  end if;
  if p_price_minor is null or p_price_minor <= 0 or p_price_minor > 100000000000 then
    raise exception 'Enter the selling price, like 45000.' using errcode = 'P0001';
  end if;
  if p_cost_minor is null or p_cost_minor < 0 or p_cost_minor > 100000000000 then
    raise exception 'Enter the cost price, like 20000.' using errcode = 'P0001';
  end if;
  if not app.is_owner(p.business_id) and (p.base_price_minor > 0
     or exists (select 1 from public.product_variants where product_id = p_product and coalesce(price_minor, 0) > 0)
     or exists (select 1 from public.product_costs where product_id = p_product)) then
    raise exception 'This product is already priced. An owner changes prices.' using errcode = '42501';
  end if;
  update public.products set base_price_minor = p_price_minor where id = p_product;
  update public.product_variants set price_minor = p_price_minor where product_id = p_product and coalesce(price_minor, 0) = 0;
  insert into public.product_costs (business_id, product_id, variant_id, cost_minor) values (p.business_id, p_product, null, p_cost_minor)
  on conflict (product_id) where variant_id is null do update set cost_minor = excluded.cost_minor, updated_by = (select auth.uid()), updated_at = now();
end;
$$;
revoke all on function public.set_new_product_prices(uuid, bigint, bigint) from public, anon;
grant execute on function public.set_new_product_prices(uuid, bigint, bigint) to authenticated;
comment on function public.set_new_product_prices is
  'Intentional SECURITY DEFINER: first prices of a new product only, by staff who may add products; owners afterwards.';

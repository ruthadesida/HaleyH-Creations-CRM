-- Which products in stock have no selling price yet, for the stock-entry screen (it then asks for the price).
-- Ids only, so it shows no prices to staff who can't see them.
create or replace function public.unpriced_stock_items(p_business_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.id from public.stock_items i
  where i.business_id = p_business_id and i.kind = 'finished_good' and i.variant_id is not null and i.archived_at is null
    and app.stock_item_selling_price(i.id) is null and app.can_prepare_opening(p_business_id)
$$;
revoke all on function public.unpriced_stock_items(uuid) from public, anon;
grant execute on function public.unpriced_stock_items(uuid) to authenticated;
comment on function public.unpriced_stock_items is 'Intentional SECURITY DEFINER: ids only, for staff who prepare opening stock.';

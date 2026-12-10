-- Owner decision 2026-12-10, after 0040: "don't restrict the function, in case someone is off; just keep an
-- audit trail." Every staff member (owner, production manager, front office) may count any kind of stock and
-- add products without a selling price. Usually production counts materials and the front office finished
-- goods, but nobody is blocked when a colleague is away.
-- Audit trail: each opening list records who entered it (opening_batches.created_by) and the owner who
-- approved it (posted_by); a product records nothing new, and its price is still set only by owners.

-- Kept as a hook in case the owner later wants counting split by role again.
create or replace function app.can_count_kind(bid uuid, p_kind text)
returns boolean language sql stable security definer set search_path = ''
as $$ select app.can_prepare_opening(bid) and p_kind in ('raw_material', 'packaging', 'finished_good') $$;

comment on function public.validate_opening_lines is 'Intentional SECURITY DEFINER: staff of the business only; reads only this business.';
comment on function public.save_opening_batch is 'Intentional SECURITY DEFINER: staff of the business; validates every line.';
comment on function public.add_opening_entry is 'Intentional SECURITY DEFINER: staff of the business; the caller''s own list only.';

-- The front office can now see (and count) materials. Costs are never selectable by anyone (column grants
-- in 20261103000007); values come only through can_view_costs functions.
drop policy if exists "read stock items by role" on public.stock_items;
create policy "read stock items by role" on public.stock_items
  for select to authenticated
  using (app.is_production(business_id) or app.is_office(business_id));

-- Unpriced products: any staff member, not only the front office.
drop policy if exists "front office adds unpriced products" on public.products;
drop policy if exists "front office adds unpriced variants" on public.product_variants;
create policy "staff add unpriced products" on public.products
  for insert to authenticated
  with check (app.can_prepare_opening(business_id) and base_price_minor = 0);
create policy "staff add unpriced variants" on public.product_variants
  for insert to authenticated
  with check (app.can_prepare_opening(business_id) and price_minor is null);

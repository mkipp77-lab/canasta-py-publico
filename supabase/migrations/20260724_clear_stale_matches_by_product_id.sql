-- Allow clear_stale_matches to target the product id returned by
-- ensure_tracked_product (which may remap u-* lista slugs to canasta).
-- Drop 3-arg overload so PostgREST resolves a single signature.
drop function if exists public.clear_stale_matches(text, text, text[]);

create or replace function public.clear_stale_matches(
  p_secret text,
  p_slug text default null,
  p_keep_stores text[] default null,
  p_product_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product_id uuid;
  deleted int := 0;
begin
  perform public._assert_cron_secret(p_secret);

  if p_product_id is not null then
    v_product_id := p_product_id;
  else
    select id into v_product_id
    from public.products
    where slug = left(trim(both from coalesce(p_slug, '')), 120);
  end if;

  if v_product_id is null then
    return jsonb_build_object('deleted', 0);
  end if;

  with doomed as (
    select pm.ctid
    from public.product_matches pm
    join public.raw_products rp on rp.id = pm.raw_product_id
    where pm.product_id = v_product_id
      and not (rp.store_id = any (coalesce(p_keep_stores, '{}'::text[])))
  )
  delete from public.product_matches pm
  using doomed d
  where pm.ctid = d.ctid;

  get diagnostics deleted = row_count;
  return jsonb_build_object(
    'deleted', deleted,
    'slug', p_slug,
    'product_id', v_product_id
  );
end;
$$;

revoke all on function public.clear_stale_matches(text, text, text[], uuid) from public;
grant execute on function public.clear_stale_matches(text, text, text[], uuid)
  to anon, authenticated, service_role;

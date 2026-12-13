-- Mi lista caps: free/trial/logged-in → 40; paid status=active (period ok) → 60.
-- "Suscriptos" = paying active, not merely trialing (trial keeps the lower cap).

create or replace function public._list_item_limit(p_user_id uuid)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
begin
  if p_user_id is null then
    return 40;
  end if;
  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return 40;
  end if;
  -- Paid perk only: active period (alerts_enabled + period not ended).
  if rec.status = 'active'
     and rec.alerts_enabled
     and (rec.current_period_end is null or rec.current_period_end > now()) then
    return 60;
  end if;
  return 40;
end;
$$;

revoke all on function public._list_item_limit(uuid) from public, anon, authenticated;

create or replace function public.add_list_item_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v_order int;
  v_limit int;
  v_result jsonb;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_product_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;

  v_limit := public._list_item_limit(p_user_id);

  select count(*)::int into n from public.user_list_items where user_id = p_user_id;
  if n >= v_limit then
    raise exception 'list_full' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = p_product_id
  ) then
    v_result := jsonb_build_object('ok', true, 'already', true, 'product_id', p_product_id);
  else
    select coalesce(max(sort_order), -1) + 1 into v_order
    from public.user_list_items where user_id = p_user_id;

    insert into public.user_list_items (user_id, product_id, sort_order)
    values (p_user_id, p_product_id, v_order);

    update public.products set list_backed = true where id = p_product_id;
    v_result := jsonb_build_object('ok', true, 'already', false, 'product_id', p_product_id);
  end if;

  if public._alert_access_ok(p_user_id) then
    insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
    values (p_user_id, p_product_id, true, now())
    on conflict (user_id, product_id) do nothing;
  end if;

  return v_result;
end;
$$;

revoke all on function public.add_list_item_for_user(text, uuid, uuid) from public;
grant execute on function public.add_list_item_for_user(text, uuid, uuid)
  to anon, authenticated, service_role;

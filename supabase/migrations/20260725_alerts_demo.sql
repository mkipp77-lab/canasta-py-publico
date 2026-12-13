-- Demo helpers for price alerts (gated by Worker ALERTS_DEMO flag).
-- Safe to apply in staging/prod: RPCs still require cron secret; Worker must enable ALERTS_DEMO.

create or replace function public.demo_set_subscription_for_user(
  p_secret text,
  p_user_id uuid,
  p_mode text,
  p_days int default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := lower(trim(both from coalesce(p_mode, '')));
  v_days int := least(greatest(coalesce(p_days, 30), 1), 90);
  v_start timestamptz := now();
  v_end timestamptz := now() + make_interval(days => v_days);
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  if v_mode = 'reset' then
    delete from public.notification_outbox where user_id = p_user_id;
    delete from public.alert_product_prefs where user_id = p_user_id;
    delete from public.push_subscriptions where user_id = p_user_id;
    delete from public.alert_subscriptions where user_id = p_user_id;
    return jsonb_build_object(
      'ok', true,
      'mode', 'reset',
      'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
    );
  end if;

  if v_mode = 'trial' then
    insert into public.alert_subscriptions (
      user_id, status, trial_started_at, trial_ends_at, trial_used,
      alerts_enabled, current_period_end, updated_at
    ) values (
      p_user_id, 'trialing', v_start, v_end, true, true, null, now()
    )
    on conflict (user_id) do update set
      status = 'trialing',
      trial_started_at = excluded.trial_started_at,
      trial_ends_at = excluded.trial_ends_at,
      trial_used = true,
      alerts_enabled = true,
      current_period_end = null,
      updated_at = now();
  elsif v_mode = 'active' then
    insert into public.alert_subscriptions (
      user_id, status, trial_used, alerts_enabled,
      current_period_end, last_paid_at, updated_at
    ) values (
      p_user_id, 'active', true, true, v_end, now(), now()
    )
    on conflict (user_id) do update set
      status = 'active',
      trial_used = true,
      alerts_enabled = true,
      current_period_end = excluded.current_period_end,
      last_paid_at = now(),
      updated_at = now();
  elsif v_mode = 'expired' then
    insert into public.alert_subscriptions (
      user_id, status, trial_used, alerts_enabled,
      trial_ends_at, current_period_end, updated_at
    ) values (
      p_user_id, 'expired', true, true, now() - interval '1 hour', now() - interval '1 hour', now()
    )
    on conflict (user_id) do update set
      status = 'expired',
      trial_used = true,
      trial_ends_at = least(coalesce(public.alert_subscriptions.trial_ends_at, now()), now() - interval '1 hour'),
      current_period_end = now() - interval '1 hour',
      updated_at = now();
  else
    return jsonb_build_object('ok', false, 'error', 'invalid_mode');
  end if;

  -- Enable alerts for current list items.
  insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
  select p_user_id, uli.product_id, true, now()
  from public.user_list_items uli
  where uli.user_id = p_user_id
  on conflict (user_id, product_id) do update set
    enabled = true,
    updated_at = now();

  return jsonb_build_object(
    'ok', true,
    'mode', v_mode,
    'days', v_days,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

create or replace function public.demo_enqueue_alert_for_user(
  p_secret text,
  p_user_id uuid,
  p_product_id uuid default null,
  p_direction text default 'down',
  p_pct numeric default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product_id uuid := p_product_id;
  v_name text;
  v_slug text;
  v_dir text := case when lower(coalesce(p_direction, 'down')) = 'up' then 'up' else 'down' end;
  v_pct numeric := greatest(abs(coalesce(p_pct, 5)), 3);
  v_old int;
  v_new int;
  v_event_id bigint;
  v_outbox_id bigint;
  v_title text;
  v_body text;
  v_dedupe text;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  if not public._alert_access_ok(p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'no_access');
  end if;

  if v_product_id is null then
    select uli.product_id into v_product_id
    from public.user_list_items uli
    where uli.user_id = p_user_id
    order by uli.sort_order, uli.created_at
    limit 1;
  end if;

  if v_product_id is null then
    return jsonb_build_object('ok', false, 'error', 'empty_list');
  end if;

  if not exists (
    select 1 from public.user_list_items
    where user_id = p_user_id and product_id = v_product_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'not_on_list');
  end if;

  insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
  values (p_user_id, v_product_id, true, now())
  on conflict (user_id, product_id) do update set
    enabled = true,
    updated_at = now();

  select name, slug into v_name, v_slug from public.products where id = v_product_id;
  v_name := coalesce(v_name, 'Producto demo');
  v_slug := coalesce(v_slug, '');

  v_old := coalesce(public._best_price_for_product(v_product_id), 10000);
  if v_dir = 'down' then
    v_new := greatest(100, floor(v_old * (1 - v_pct / 100.0))::int);
    v_title := 'Bajó de precio (demo)';
  else
    v_new := floor(v_old * (1 + v_pct / 100.0))::int;
    v_title := 'Subió de precio (demo)';
  end if;

  insert into public.price_change_events (
    product_id, old_best_gs, new_best_gs, pct_change, direction
  ) values (
    v_product_id, v_old, v_new,
    case when v_dir = 'down' then -v_pct else v_pct end,
    v_dir
  ) returning id into v_event_id;

  v_body := v_name || ' ' ||
    case when v_dir = 'down' then 'bajó ' else 'subió ' end ||
    trim(to_char(v_pct, '9990.0')) || '% · demo · Gs ' ||
    to_char(v_old, 'FM999G999G999') || ' → Gs ' || to_char(v_new, 'FM999G999G999');

  -- Unique per call so demos can fire repeatedly the same day.
  v_dedupe := 'demo:' || p_user_id::text || ':' || v_product_id::text || ':' ||
    extract(epoch from now())::bigint::text;

  insert into public.notification_outbox (
    user_id, product_id, event_id, dedupe_key, title, body, url, status
  ) values (
    p_user_id,
    v_product_id,
    v_event_id,
    v_dedupe,
    v_title,
    left(v_body, 180),
    '/?view=alerts',
    'pending'
  ) returning id into v_outbox_id;

  return jsonb_build_object(
    'ok', true,
    'product_id', v_product_id,
    'slug', v_slug,
    'name', v_name,
    'direction', v_dir,
    'old_best_gs', v_old,
    'new_best_gs', v_new,
    'event_id', v_event_id,
    'outbox_id', v_outbox_id
  );
end;
$$;

revoke all on function public.demo_set_subscription_for_user(text, uuid, text, int) from public;
revoke all on function public.demo_enqueue_alert_for_user(text, uuid, uuid, text, numeric) from public;
grant execute on function public.demo_set_subscription_for_user(text, uuid, text, int)
  to anon, authenticated, service_role;
grant execute on function public.demo_enqueue_alert_for_user(text, uuid, uuid, text, numeric)
  to anon, authenticated, service_role;

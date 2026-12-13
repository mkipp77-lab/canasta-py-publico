-- Admin: extend / renew free alert trial by N days (default 15).
-- Semantics:
--   • trialing with trial_ends_at in the future → add N days to existing end
--   • expired / canceled / past trial / no row → status=trialing, trial_ends_at=now()+N
--   • active paid (status=active AND current_period_end > now()) → reject active_paid
-- Always sets alerts_enabled=true so admin renewal restores push delivery.
-- Effective trial threshold stays 3% (queue uses 3 for non-active).

create or replace function public.admin_extend_trial_for_user(
  p_secret text,
  p_user_id uuid,
  p_days int default 15
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days int := least(greatest(coalesce(p_days, 15), 1), 90);
  rec public.alert_subscriptions%rowtype;
  v_mode text;
  v_new_end timestamptz;
  v_started timestamptz;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  select * into rec from public.alert_subscriptions where user_id = p_user_id;

  if found
     and rec.status = 'active'
     and rec.current_period_end is not null
     and rec.current_period_end > now() then
    return jsonb_build_object(
      'ok', false,
      'error', 'active_paid',
      'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
    );
  end if;

  if found
     and rec.status = 'trialing'
     and rec.trial_ends_at is not null
     and rec.trial_ends_at > now() then
    v_mode := 'extend';
    v_new_end := rec.trial_ends_at + make_interval(days => v_days);
    v_started := coalesce(rec.trial_started_at, now());
  else
    v_mode := 'renew';
    v_new_end := now() + make_interval(days => v_days);
    v_started := now();
  end if;

  insert into public.alert_subscriptions (
    user_id, status, trial_used, trial_started_at, trial_ends_at,
    alerts_enabled, updated_at
  ) values (
    p_user_id, 'trialing', true, v_started, v_new_end, true, now()
  )
  on conflict (user_id) do update set
    status = 'trialing',
    trial_used = true,
    trial_started_at = excluded.trial_started_at,
    trial_ends_at = excluded.trial_ends_at,
    alerts_enabled = true,
    updated_at = now();

  insert into public.alert_product_prefs (user_id, product_id, enabled, updated_at)
  select p_user_id, uli.product_id, true, now()
  from public.user_list_items uli
  where uli.user_id = p_user_id
  on conflict (user_id, product_id) do update set
    enabled = true,
    updated_at = now();

  return jsonb_build_object(
    'ok', true,
    'action', 'extend_trial',
    'mode', v_mode,
    'days', v_days,
    'subscription', public.get_alert_subscription_for_user(p_secret, p_user_id)
  );
end;
$$;

revoke all on function public.admin_extend_trial_for_user(text, uuid, int) from public;
grant execute on function public.admin_extend_trial_for_user(text, uuid, int)
  to anon, authenticated, service_role;

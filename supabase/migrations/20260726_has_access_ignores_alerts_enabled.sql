-- has_access = subscription entitlement (trialing|active with valid dates).
-- Pausing notifications (alerts_enabled=false) must NOT clear has_access —
-- that was making the UI show "venció" / Ueno renew while the period was still live.
-- Notification queueing still uses _alert_access_ok (requires alerts_enabled).

create or replace function public.get_alert_subscription_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.alert_subscriptions%rowtype;
  v_access boolean;
  v_days int;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_user' using errcode = '22023';
  end if;

  select * into rec from public.alert_subscriptions where user_id = p_user_id;
  if not found then
    return jsonb_build_object(
      'ok', true,
      'status', 'none',
      'has_access', false,
      'trial_used', false,
      'alerts_enabled', false,
      'alert_pct_threshold', 3
    );
  end if;

  if rec.status = 'trialing' and rec.trial_ends_at is not null and rec.trial_ends_at <= now() then
    update public.alert_subscriptions
    set status = 'expired', updated_at = now()
    where user_id = p_user_id;
    rec.status := 'expired';
  end if;
  if rec.status = 'active' and rec.current_period_end is not null and rec.current_period_end <= now() then
    update public.alert_subscriptions
    set status = 'expired', updated_at = now()
    where user_id = p_user_id;
    rec.status := 'expired';
  end if;

  -- Entitlement only — ignore alerts_enabled (pause).
  v_access := case
    when rec.status = 'trialing' then
      rec.trial_ends_at is not null and rec.trial_ends_at > now()
    when rec.status = 'active' then
      rec.current_period_end is null or rec.current_period_end > now()
    else false
  end;

  v_days := case
    when rec.status = 'trialing' and rec.trial_ends_at is not null
      then greatest(0, ceil(extract(epoch from (rec.trial_ends_at - now())) / 86400.0)::int)
    when rec.status = 'active' and rec.current_period_end is not null
      then greatest(0, ceil(extract(epoch from (rec.current_period_end - now())) / 86400.0)::int)
    else 0
  end;

  return jsonb_build_object(
    'ok', true,
    'status', rec.status,
    'has_access', v_access,
    'alerts_enabled', rec.alerts_enabled,
    'trial_used', rec.trial_used,
    'trial_started_at', rec.trial_started_at,
    'trial_ends_at', rec.trial_ends_at,
    'current_period_end', rec.current_period_end,
    'days_remaining', v_days,
    -- Effective threshold: paid pick their value; trial (and everyone else) fixed 3%.
    'alert_pct_threshold', case
      when rec.status = 'active' then coalesce(rec.alert_pct_threshold, 3)
      else 3
    end,
    'pagopar_pedido_comercio', rec.pagopar_pedido_comercio,
    'pagopar_hash', rec.pagopar_hash
  );
end;
$$;

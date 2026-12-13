-- Alerts feed tab: per-user notification history + seen/unread tracking.
-- The Worker calls these with CRON_SECRET (security definer, deny-all RLS tables).

alter table public.alert_subscriptions
  add column if not exists alerts_seen_at timestamptz;

create or replace function public.list_alert_feed_for_user(
  p_secret text,
  p_user_id uuid,
  p_limit int default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_seen timestamptz;
  v_unread int;
  v_items jsonb;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select alerts_seen_at into v_seen
  from public.alert_subscriptions
  where user_id = p_user_id;

  select count(*)::int into v_unread
  from public.notification_outbox o
  where o.user_id = p_user_id
    and o.status <> 'cancelled'
    and o.created_at > coalesce(v_seen, 'epoch'::timestamptz);

  select coalesce(jsonb_agg(row_json order by created_at desc), '[]'::jsonb)
  into v_items
  from (
    select jsonb_build_object(
      'id', o.id,
      'product_id', o.product_id,
      'product_name', p.name,
      'slug', p.slug,
      'title', o.title,
      'body', o.body,
      'url', o.url,
      'status', o.status,
      'created_at', o.created_at,
      'sent_at', o.sent_at,
      'unread', (o.created_at > coalesce(v_seen, 'epoch'::timestamptz))
    ) as row_json,
    o.created_at
    from public.notification_outbox o
    left join public.products p on p.id = o.product_id
    where o.user_id = p_user_id
      and o.status <> 'cancelled'
    order by o.created_at desc
    limit v_limit
  ) t;

  return jsonb_build_object(
    'ok', true,
    'seen_at', v_seen,
    'unread', v_unread,
    'items', v_items
  );
end;
$$;

create or replace function public.mark_alerts_seen_for_user(
  p_secret text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  update public.alert_subscriptions
  set alerts_seen_at = now(), updated_at = now()
  where user_id = p_user_id;
  return jsonb_build_object('ok', true, 'seen_at', now());
end;
$$;

revoke all on function public.list_alert_feed_for_user(text, uuid, int) from public;
revoke all on function public.mark_alerts_seen_for_user(text, uuid) from public;
grant execute on function public.list_alert_feed_for_user(text, uuid, int) to anon, authenticated, service_role;
grant execute on function public.mark_alerts_seen_for_user(text, uuid) to anon, authenticated, service_role;

-- Fix claim_notification_outbox: data-modifying CTE cannot live inside a
-- scalar subquery ("WITH clause containing a data-modifying statement must
-- be at the top level"). Run the CTE as a top-level statement with SELECT INTO.

create or replace function public.claim_notification_outbox(
  p_secret text,
  p_limit int default 40
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_result jsonb;
begin
  perform public._assert_cron_secret(p_secret);

  with due as (
    select id
    from public.notification_outbox
    where status = 'pending'
      and next_attempt_at <= now()
    order by created_at asc
    limit v_limit
    for update skip locked
  ),
  bumped as (
    update public.notification_outbox o
    set attempts = o.attempts + 1,
        next_attempt_at = now() + interval '2 minutes'
    from due
    where o.id = due.id
    returning o.id, o.user_id, o.product_id, o.event_id, o.title, o.body, o.url, o.attempts
  )
  select jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'user_id', b.user_id,
      'product_id', b.product_id,
      'event_id', b.event_id,
      'title', b.title,
      'body', b.body,
      'url', b.url,
      'attempts', b.attempts,
      'subscriptions', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', ps.id,
            'endpoint', ps.endpoint,
            'p256dh', ps.p256dh,
            'auth', ps.auth
          )
        )
        from public.push_subscriptions ps
        where ps.user_id = b.user_id
          and ps.fail_count < 8
      ), '[]'::jsonb)
    )
  )
  into v_result
  from bumped b;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function public.claim_notification_outbox(text, int) from public;
grant execute on function public.claim_notification_outbox(text, int)
  to anon, authenticated, service_role;

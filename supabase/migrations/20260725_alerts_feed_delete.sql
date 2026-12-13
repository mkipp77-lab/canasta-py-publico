-- Swipe-to-delete on the Alertas tab: users remove their own feed rows.
-- Called by the Worker with CRON_SECRET (notification_outbox is deny-all RLS).

create or replace function public.delete_alert_for_user(
  p_secret text,
  p_user_id uuid,
  p_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n int := 0;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  delete from public.notification_outbox
  where id = p_id and user_id = p_user_id;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0, 'deleted', n);
end;
$$;

revoke all on function public.delete_alert_for_user(text, uuid, bigint) from public;
grant execute on function public.delete_alert_for_user(text, uuid, bigint) to anon, authenticated, service_role;

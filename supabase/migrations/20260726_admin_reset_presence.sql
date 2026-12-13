-- Admin: wipe all app_presence rows (activity / anonymous tracking reset).
-- Clears hits, unique visitors, and «Anónimos recientes» shown in Admin → Actividad.
-- Does NOT touch users, subscriptions, push_subscriptions, outbox, alerts feed, or price data.

create or replace function public.admin_reset_presence_for_secret(
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  perform public._assert_cron_secret(p_secret);
  -- WHERE true: Supabase supautils rejects unqualified DELETE.
  delete from public.app_presence where true;
  get diagnostics v_deleted = row_count;
  return jsonb_build_object(
    'ok', true,
    'deleted', v_deleted
  );
end;
$$;

revoke all on function public.admin_reset_presence_for_secret(text) from public;
grant execute on function public.admin_reset_presence_for_secret(text)
  to anon, authenticated, service_role;

-- Fix: Supabase supautils rejects unqualified DELETE ("DELETE requires a WHERE clause").
-- Admin «Reiniciar actividad» was returning 400 from PostgREST for that reason.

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

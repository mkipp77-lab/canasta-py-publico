-- Soft-delete path for "Detener y borrar": remove scan (+ cascaded lines).
-- Worker may also DELETE via service role; this RPC keeps the cron-secret pattern.

create or replace function public.delete_receipt_scan_for_user(
  p_secret text,
  p_user_id uuid,
  p_scan_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_scan_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select user_id into v_owner from public.receipt_scans where id = p_scan_id;
  if v_owner is null or v_owner <> p_user_id then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  delete from public.receipt_scans where id = p_scan_id;

  return jsonb_build_object('ok', true, 'id', p_scan_id);
end;
$$;

revoke all on function public.delete_receipt_scan_for_user(text, uuid, uuid) from public;
grant execute on function public.delete_receipt_scan_for_user(text, uuid, uuid)
  to anon, authenticated, service_role;

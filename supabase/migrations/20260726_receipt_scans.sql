-- Análisis de factura del súper (MVP).
-- Pattern: RLS deny-all + SECURITY DEFINER RPCs gated by _assert_cron_secret.
-- Worker never stores long-lived receipt images — OCR text + sha256 only.

create table if not exists public.receipt_scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'processing'
    check (status in ('processing', 'matching', 'ready', 'failed')),
  store_hint text,
  image_sha256 text,
  ocr_text text,
  line_count int not null default 0,
  paid_total_gs bigint,
  market_best_total_gs bigint,
  savings_gs bigint,
  error_message text,
  meta jsonb not null default '{}'::jsonb
);

create index if not exists receipt_scans_user_created_idx
  on public.receipt_scans (user_id, created_at desc);

create index if not exists receipt_scans_user_month_idx
  on public.receipt_scans (user_id, created_at);

alter table public.receipt_scans enable row level security;

drop policy if exists receipt_scans_deny_all on public.receipt_scans;
create policy receipt_scans_deny_all on public.receipt_scans
  for all to anon, authenticated
  using (false) with check (false);

create table if not exists public.receipt_lines (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.receipt_scans (id) on delete cascade,
  line_no int not null,
  code text,
  code_kind text check (code_kind is null or code_kind in ('ean13', 'internal', 'unknown')),
  name_raw text not null,
  name_norm text,
  search_query text,
  unit_price_gs int,
  qty numeric,
  weight_g int,
  sold_by text not null default 'unit'
    check (sold_by in ('unit', 'weight')),
  subtotal_gs int,
  match_status text not null default 'pending'
    check (match_status in (
      'pending', 'matched', 'needs_review', 'unmatched', 'skipped', 'confirmed'
    )),
  match_score numeric,
  match_name text,
  match_store_id text,
  match_external_id text,
  match_url text,
  match_image_url text,
  best_price_gs int,
  best_store_id text,
  market_unit_price_gs int,
  market_line_total_gs int,
  savings_gs int,
  user_confirmed boolean not null default false,
  candidates jsonb not null default '[]'::jsonb,
  meta jsonb not null default '{}'::jsonb,
  unique (scan_id, line_no)
);

create index if not exists receipt_lines_scan_idx
  on public.receipt_lines (scan_id, line_no);

alter table public.receipt_lines enable row level security;

drop policy if exists receipt_lines_deny_all on public.receipt_lines;
create policy receipt_lines_deny_all on public.receipt_lines
  for all to anon, authenticated
  using (false) with check (false);

-- ---------------------------------------------------------------------------
-- Quota: count scans created this Asunción calendar month (non-failed).
-- ---------------------------------------------------------------------------

create or replace function public.count_receipt_scans_this_month(
  p_secret text,
  p_user_id uuid
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month_start timestamptz;
  v_count int;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  v_month_start := date_trunc(
    'month',
    timezone('America/Asuncion', now())
  ) at time zone 'America/Asuncion';

  select count(*)::int into v_count
  from public.receipt_scans
  where user_id = p_user_id
    and created_at >= v_month_start
    and status <> 'failed';

  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.count_receipt_scans_this_month(text, uuid) from public;
grant execute on function public.count_receipt_scans_this_month(text, uuid)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Create scan + lines atomically. Returns scan id.
-- p_lines: [{line_no, code, code_kind, name_raw, name_norm, search_query,
--   unit_price_gs, qty, weight_g, sold_by, subtotal_gs, meta?}]
-- ---------------------------------------------------------------------------

create or replace function public.create_receipt_scan_for_user(
  p_secret text,
  p_user_id uuid,
  p_image_sha256 text default null,
  p_ocr_text text default null,
  p_store_hint text default null,
  p_lines jsonb default '[]'::jsonb,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scan_id uuid;
  v_line jsonb;
  v_count int := 0;
  v_paid bigint := 0;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  insert into public.receipt_scans (
    user_id, status, image_sha256, ocr_text, store_hint, meta
  ) values (
    p_user_id,
    'matching',
    nullif(trim(coalesce(p_image_sha256, '')), ''),
    p_ocr_text,
    nullif(trim(coalesce(p_store_hint, '')), ''),
    coalesce(p_meta, '{}'::jsonb)
  )
  returning id into v_scan_id;

  for v_line in
    select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    v_count := v_count + 1;
    v_paid := v_paid + coalesce((v_line->>'subtotal_gs')::bigint, 0);

    insert into public.receipt_lines (
      scan_id, line_no, code, code_kind, name_raw, name_norm, search_query,
      unit_price_gs, qty, weight_g, sold_by, subtotal_gs, meta
    ) values (
      v_scan_id,
      coalesce((v_line->>'line_no')::int, v_count),
      nullif(trim(coalesce(v_line->>'code', '')), ''),
      nullif(trim(coalesce(v_line->>'code_kind', '')), ''),
      left(trim(coalesce(v_line->>'name_raw', 'ítem')), 240),
      nullif(left(trim(coalesce(v_line->>'name_norm', '')), 240), ''),
      nullif(left(trim(coalesce(v_line->>'search_query', '')), 200), ''),
      nullif((v_line->>'unit_price_gs')::int, 0),
      nullif((v_line->>'qty')::numeric, 0),
      nullif((v_line->>'weight_g')::int, 0),
      case
        when lower(coalesce(v_line->>'sold_by', 'unit')) = 'weight' then 'weight'
        else 'unit'
      end,
      nullif((v_line->>'subtotal_gs')::int, 0),
      coalesce(v_line->'meta', '{}'::jsonb)
    );
  end loop;

  update public.receipt_scans
  set line_count = v_count,
      paid_total_gs = case when v_paid > 0 then v_paid else null end,
      updated_at = now()
  where id = v_scan_id;

  return jsonb_build_object(
    'ok', true,
    'id', v_scan_id,
    'line_count', v_count,
    'paid_total_gs', case when v_paid > 0 then v_paid else null end
  );
end;
$$;

revoke all on function public.create_receipt_scan_for_user(text, uuid, text, text, text, jsonb, jsonb) from public;
grant execute on function public.create_receipt_scan_for_user(text, uuid, text, text, text, jsonb, jsonb)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Update one line match result.
-- ---------------------------------------------------------------------------

create or replace function public.update_receipt_line_for_user(
  p_secret text,
  p_user_id uuid,
  p_scan_id uuid,
  p_line_no int,
  p_patch jsonb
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
  if p_user_id is null or p_scan_id is null or p_line_no is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select user_id into v_owner from public.receipt_scans where id = p_scan_id;
  if v_owner is null or v_owner <> p_user_id then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  update public.receipt_lines l
  set
    match_status = coalesce(nullif(p_patch->>'match_status', ''), l.match_status),
    match_score = coalesce((p_patch->>'match_score')::numeric, l.match_score),
    match_name = coalesce(p_patch->>'match_name', l.match_name),
    match_store_id = coalesce(p_patch->>'match_store_id', l.match_store_id),
    match_external_id = coalesce(p_patch->>'match_external_id', l.match_external_id),
    match_url = coalesce(p_patch->>'match_url', l.match_url),
    match_image_url = coalesce(p_patch->>'match_image_url', l.match_image_url),
    best_price_gs = coalesce((p_patch->>'best_price_gs')::int, l.best_price_gs),
    best_store_id = coalesce(p_patch->>'best_store_id', l.best_store_id),
    market_unit_price_gs = coalesce((p_patch->>'market_unit_price_gs')::int, l.market_unit_price_gs),
    market_line_total_gs = coalesce((p_patch->>'market_line_total_gs')::int, l.market_line_total_gs),
    savings_gs = coalesce((p_patch->>'savings_gs')::int, l.savings_gs),
    user_confirmed = coalesce((p_patch->>'user_confirmed')::boolean, l.user_confirmed),
    candidates = case
      when p_patch ? 'candidates' then coalesce(p_patch->'candidates', '[]'::jsonb)
      else l.candidates
    end,
    meta = case
      when p_patch ? 'meta' then coalesce(l.meta, '{}'::jsonb) || coalesce(p_patch->'meta', '{}'::jsonb)
      else l.meta
    end
  where l.scan_id = p_scan_id and l.line_no = p_line_no;

  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  update public.receipt_scans set updated_at = now() where id = p_scan_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.update_receipt_line_for_user(text, uuid, uuid, int, jsonb) from public;
grant execute on function public.update_receipt_line_for_user(text, uuid, uuid, int, jsonb)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Finalize scan totals / status.
-- ---------------------------------------------------------------------------

create or replace function public.finalize_receipt_scan_for_user(
  p_secret text,
  p_user_id uuid,
  p_scan_id uuid,
  p_status text default 'ready',
  p_error_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_paid bigint;
  v_market bigint;
  v_savings bigint;
  v_status text := lower(trim(coalesce(p_status, 'ready')));
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_scan_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;
  if v_status not in ('processing', 'matching', 'ready', 'failed') then
    v_status := 'ready';
  end if;

  select user_id into v_owner from public.receipt_scans where id = p_scan_id;
  if v_owner is null or v_owner <> p_user_id then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select
    coalesce(sum(subtotal_gs), 0),
    coalesce(sum(market_line_total_gs), 0),
    coalesce(sum(greatest(coalesce(savings_gs, 0), 0)), 0)
  into v_paid, v_market, v_savings
  from public.receipt_lines
  where scan_id = p_scan_id;

  update public.receipt_scans
  set
    status = v_status,
    paid_total_gs = case when v_paid > 0 then v_paid else paid_total_gs end,
    market_best_total_gs = case when v_market > 0 then v_market else null end,
    savings_gs = v_savings,
    error_message = case when v_status = 'failed' then left(coalesce(p_error_message, 'error'), 240) else null end,
    updated_at = now()
  where id = p_scan_id;

  return jsonb_build_object(
    'ok', true,
    'id', p_scan_id,
    'status', v_status,
    'paid_total_gs', v_paid,
    'market_best_total_gs', v_market,
    'savings_gs', v_savings
  );
end;
$$;

revoke all on function public.finalize_receipt_scan_for_user(text, uuid, uuid, text, text) from public;
grant execute on function public.finalize_receipt_scan_for_user(text, uuid, uuid, text, text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Get one scan + lines (owner only).
-- ---------------------------------------------------------------------------

create or replace function public.get_receipt_scan_for_user(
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
  v_scan jsonb;
  v_lines jsonb;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null or p_scan_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'id', s.id,
    'user_id', s.user_id,
    'created_at', s.created_at,
    'updated_at', s.updated_at,
    'status', s.status,
    'store_hint', s.store_hint,
    'image_sha256', s.image_sha256,
    'line_count', s.line_count,
    'paid_total_gs', s.paid_total_gs,
    'market_best_total_gs', s.market_best_total_gs,
    'savings_gs', s.savings_gs,
    'error_message', s.error_message,
    'meta', s.meta,
    'ocr_text', s.ocr_text
  )
  into v_scan
  from public.receipt_scans s
  where s.id = p_scan_id and s.user_id = p_user_id;

  if v_scan is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  select coalesce(jsonb_agg(row_json order by line_no), '[]'::jsonb)
  into v_lines
  from (
    select jsonb_build_object(
      'id', l.id,
      'line_no', l.line_no,
      'code', l.code,
      'code_kind', l.code_kind,
      'name_raw', l.name_raw,
      'name_norm', l.name_norm,
      'search_query', l.search_query,
      'unit_price_gs', l.unit_price_gs,
      'qty', l.qty,
      'weight_g', l.weight_g,
      'sold_by', l.sold_by,
      'subtotal_gs', l.subtotal_gs,
      'match_status', l.match_status,
      'match_score', l.match_score,
      'match_name', l.match_name,
      'match_store_id', l.match_store_id,
      'match_external_id', l.match_external_id,
      'match_url', l.match_url,
      'match_image_url', l.match_image_url,
      'best_price_gs', l.best_price_gs,
      'best_store_id', l.best_store_id,
      'market_unit_price_gs', l.market_unit_price_gs,
      'market_line_total_gs', l.market_line_total_gs,
      'savings_gs', l.savings_gs,
      'user_confirmed', l.user_confirmed,
      'candidates', l.candidates,
      'meta', l.meta
    ) as row_json,
    l.line_no
    from public.receipt_lines l
    where l.scan_id = p_scan_id
    order by l.line_no
  ) t;

  return jsonb_build_object('ok', true, 'scan', v_scan, 'lines', v_lines);
end;
$$;

revoke all on function public.get_receipt_scan_for_user(text, uuid, uuid) from public;
grant execute on function public.get_receipt_scan_for_user(text, uuid, uuid)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Short history (no OCR blob).
-- ---------------------------------------------------------------------------

create or replace function public.list_receipt_scans_for_user(
  p_secret text,
  p_user_id uuid,
  p_limit int default 10
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 30);
  v_items jsonb;
begin
  perform public._assert_cron_secret(p_secret);
  if p_user_id is null then
    raise exception 'invalid_args' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(row_json order by created_at desc), '[]'::jsonb)
  into v_items
  from (
    select jsonb_build_object(
      'id', s.id,
      'created_at', s.created_at,
      'status', s.status,
      'store_hint', s.store_hint,
      'line_count', s.line_count,
      'paid_total_gs', s.paid_total_gs,
      'market_best_total_gs', s.market_best_total_gs,
      'savings_gs', s.savings_gs,
      'error_message', s.error_message
    ) as row_json,
    s.created_at
    from public.receipt_scans s
    where s.user_id = p_user_id
    order by s.created_at desc
    limit v_limit
  ) t;

  return jsonb_build_object('ok', true, 'items', v_items);
end;
$$;

revoke all on function public.list_receipt_scans_for_user(text, uuid, int) from public;
grant execute on function public.list_receipt_scans_for_user(text, uuid, int)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Mark failed early (OCR / parse errors before lines exist).
-- ---------------------------------------------------------------------------

create or replace function public.fail_receipt_scan_for_user(
  p_secret text,
  p_user_id uuid,
  p_scan_id uuid,
  p_error_message text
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

  update public.receipt_scans
  set status = 'failed',
      error_message = left(coalesce(p_error_message, 'error'), 240),
      updated_at = now()
  where id = p_scan_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.fail_receipt_scan_for_user(text, uuid, uuid, text) from public;
grant execute on function public.fail_receipt_scan_for_user(text, uuid, uuid, text)
  to anon, authenticated, service_role;

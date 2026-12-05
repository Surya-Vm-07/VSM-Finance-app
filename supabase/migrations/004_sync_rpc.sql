-- 004 · Sync endpoints: idempotent ledger push and watermark pull.
--
-- Both functions are SECURITY INVOKER: every read and write goes through RLS
-- and the ledger trigger exactly as a direct insert/select by the user would.
-- They add idempotency, per-entry error capture and dependency closure; they
-- grant no access the caller did not already have.

-- ---------------------------------------------------------------- wire formats
-- Timestamps are canonical UTC with millisecond precision, the same text the
-- ledger hash uses, so the device can re-verify every pulled entry.
create function app.sync_ts(p timestamptz)
returns text
language sql immutable set search_path = ''
as $$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create function app.sync_branch_json(b public.branches)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id, 'org_id', b.org_id, 'name', b.name, 'code', b.code, 'city', b.city, 'server_seq', b.server_seq)
$$;

create function app.sync_borrower_json(r public.borrowers)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id, 'org_id', r.org_id, 'branch_id', r.branch_id, 'display_name', r.display_name,
    'occupation', r.occupation, 'native_place', r.native_place, 'address', r.address, 'phone', r.phone,
    'notes', r.notes, 'created_by', r.created_by, 'device_id', r.device_id,
    'created_at', app.sync_ts(r.created_at), 'updated_at', app.sync_ts(r.updated_at),
    'deleted_at', app.sync_ts(r.deleted_at), 'row_version', r.row_version, 'server_seq', r.server_seq)
$$;

create function app.sync_loan_json(l public.loans)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id, 'org_id', l.org_id, 'branch_id', l.branch_id, 'borrower_id', l.borrower_id, 'loan_no', l.loan_no,
    'frequency', l.frequency, 'principal_minor', l.principal_minor, 'interest_minor', l.interest_minor,
    'installment_minor', l.installment_minor, 'installments_count', l.installments_count,
    'start_date', to_char(l.start_date, 'YYYY-MM-DD'), 'first_due_date', to_char(l.first_due_date, 'YYYY-MM-DD'),
    'grace_days', l.grace_days, 'skip_sundays', l.skip_sundays, 'status', l.status,
    'assigned_agent_id', l.assigned_agent_id, 'closed_at', app.sync_ts(l.closed_at),
    'created_by', l.created_by, 'device_id', l.device_id,
    'created_at', app.sync_ts(l.created_at), 'updated_at', app.sync_ts(l.updated_at),
    'row_version', l.row_version, 'server_seq', l.server_seq)
$$;

create function app.sync_entry_json(e public.ledger_entries)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id, 'org_id', e.org_id, 'branch_id', e.branch_id, 'loan_id', e.loan_id, 'chain_index', e.chain_index,
    'kind', e.kind, 'direction', e.direction, 'amount_minor', e.amount_minor, 'principal_minor', e.principal_minor,
    'interest_minor', e.interest_minor, 'mode', e.mode, 'receipt_no', e.receipt_no,
    'value_date', to_char(e.value_date, 'YYYY-MM-DD'), 'occurred_at', app.sync_ts(e.occurred_at),
    'parent_txn_id', e.parent_txn_id, 'reason', e.reason,
    'gps_lat', e.gps_lat, 'gps_lng', e.gps_lng, 'gps_accuracy_m', e.gps_accuracy_m,
    'collector_id', e.collector_id, 'device_id', e.device_id, 'client_mutation_id', e.client_mutation_id,
    'prev_hash', e.prev_hash, 'entry_hash', e.entry_hash, 'server_seq', e.server_seq)
$$;

-- ---------------------------------------------------------------- push
-- Result per entry, in input order:
--   APPLIED    inserted now                       → chain_index, prev_hash, entry_hash, server_seq
--   DUPLICATE  this mutation was already applied   → the stored position (a lost acknowledgement)
--   CONFLICT   chain head moved                    → expected {expected_index, expected_prev_hash}
--   SKIPPED    an earlier entry of the same loan in this batch failed; not attempted
--   REJECTED   refused                             → code (SQLSTATE) + message; 42501 carries no detail
--
-- The idempotency lookup runs BEFORE the insert. Without it a replay reaches
-- the chain trigger first and comes back as a misleading VSM01.
create function public.sync_push(p_entries jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_out      jsonb := '[]'::jsonb;
  v_item     jsonb;
  v_row      public.ledger_entries;
  v_old      public.ledger_entries;
  v_blocked  uuid[] := '{}';
  v_state    text;
  v_detail   text;
  v_msg      text;
  v_key      jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) > 200 then
    raise exception 'push batch must be a JSON array of at most 200 entries' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_entries) loop
    v_key := jsonb_build_object('id', v_item->'id', 'client_mutation_id', v_item->'client_mutation_id');
    begin
      -- server-owned columns are never taken from the client
      v_row := jsonb_populate_record(null::public.ledger_entries, v_item - 'server_seq' - 'received_at');
    exception when others then
      v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', 'VSM04', 'message', 'malformed entry'));
      continue;
    end;

    if v_row.loan_id = any (v_blocked) then
      v_out := v_out || (v_key || jsonb_build_object('status', 'SKIPPED'));
      continue;
    end if;

    -- RLS applies here too: only rows the caller may see can match.
    select * into v_old from public.ledger_entries
     where org_id = v_row.org_id and client_mutation_id = v_row.client_mutation_id;
    if found then
      if v_old.id = v_row.id then
        v_out := v_out || (v_key || jsonb_build_object('status', 'DUPLICATE', 'chain_index', v_old.chain_index,
          'prev_hash', v_old.prev_hash, 'entry_hash', v_old.entry_hash, 'server_seq', v_old.server_seq));
      else
        v_blocked := v_blocked || v_row.loan_id;
        v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', 'VSM04',
          'message', 'client_mutation_id already used by another entry'));
      end if;
      continue;
    end if;

    begin
      insert into public.ledger_entries values (v_row.*) returning * into v_row;
      v_out := v_out || (v_key || jsonb_build_object('status', 'APPLIED', 'chain_index', v_row.chain_index,
        'prev_hash', v_row.prev_hash, 'entry_hash', v_row.entry_hash, 'server_seq', v_row.server_seq));
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_detail = pg_exception_detail, v_msg = message_text;
      v_blocked := v_blocked || v_row.loan_id;
      if v_state = 'VSM01' then
        v_out := v_out || (v_key || jsonb_build_object('status', 'CONFLICT', 'expected', v_detail::jsonb));
      elsif v_state = '42501' then
        v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', '42501', 'message', 'forbidden'));
      else
        v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', v_state, 'message', v_msg));
      end if;
    end;
  end loop;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------- pull
-- Rows of one org with server_seq > p_after, oldest first, at most p_limit.
-- server_seq is assigned under a per-org row lock held to commit, so it is
-- commit-ordered: a watermark never skips a row that commits later.
--
-- `deps` closes over parents (loan → borrower → branch) whose own server_seq
-- is beyond this page (e.g. a loan edited after its entries), so the device
-- can always satisfy its foreign keys. Deps are idempotent upserts; they do
-- not advance the watermark.
create function public.sync_pull(p_org uuid, p_after bigint, p_limit integer default 500)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_result jsonb;
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'not a member of this organisation' using errcode = '42501';
  end if;

  with page as (
    select * from (
      select b.server_seq as seq, 'branch'::text as entity, b.id, null::uuid as loan_id, null::uuid as borrower_id,
             b.id as branch_id, app.sync_branch_json(b) as data
        from public.branches b where b.org_id = p_org and b.server_seq > p_after
      union all
      select r.server_seq, 'borrower', r.id, null, r.id, r.branch_id, app.sync_borrower_json(r)
        from public.borrowers r where r.org_id = p_org and r.server_seq > p_after
      union all
      select l.server_seq, 'loan', l.id, l.id, l.borrower_id, l.branch_id, app.sync_loan_json(l)
        from public.loans l where l.org_id = p_org and l.server_seq > p_after
      union all
      select e.server_seq, 'ledger_entry', e.id, e.loan_id, null, e.branch_id, app.sync_entry_json(e)
        from public.ledger_entries e where e.org_id = p_org and e.server_seq > p_after
    ) u
    order by seq
    limit v_limit
  ),
  dep_loans as (
    select l.* from public.loans l
     where l.org_id = p_org
       and l.id in (select loan_id from page where entity = 'ledger_entry')
       and l.id not in (select id from page where entity = 'loan')
  ),
  dep_borrowers as (
    select r.* from public.borrowers r
     where r.org_id = p_org
       and r.id in (select borrower_id from page where entity = 'loan' union select borrower_id from dep_loans)
       and r.id not in (select id from page where entity = 'borrower')
  ),
  dep_branches as (
    select b.* from public.branches b
     where b.org_id = p_org
       and b.id in (select branch_id from page union select branch_id from dep_loans union select branch_id from dep_borrowers)
       and b.id not in (select id from page where entity = 'branch')
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object('entity', entity, 'seq', seq, 'data', data) order by seq) from page), '[]'::jsonb),
    'deps', coalesce((
       select jsonb_agg(d order by ord) from (
         select 1 as ord, jsonb_build_object('entity', 'branch', 'data', app.sync_branch_json(b)) as d from dep_branches b
         union all select 2, jsonb_build_object('entity', 'borrower', 'data', app.sync_borrower_json(r)) from dep_borrowers r
         union all select 3, jsonb_build_object('entity', 'loan', 'data', app.sync_loan_json(l)) from dep_loans l
       ) x), '[]'::jsonb),
    'max_seq', coalesce((select max(seq) from page), p_after),
    'has_more', (select count(*) from page) = v_limit
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------- privileges
revoke all on function app.sync_ts(timestamptz), app.sync_branch_json(public.branches),
  app.sync_borrower_json(public.borrowers), app.sync_loan_json(public.loans),
  app.sync_entry_json(public.ledger_entries) from public;
grant execute on function app.sync_ts(timestamptz), app.sync_branch_json(public.branches),
  app.sync_borrower_json(public.borrowers), app.sync_loan_json(public.loans),
  app.sync_entry_json(public.ledger_entries) to authenticated;

revoke all on function public.sync_push(jsonb), public.sync_pull(uuid, bigint, integer) from public, anon;
grant execute on function public.sync_push(jsonb), public.sync_pull(uuid, bigint, integer) to authenticated;

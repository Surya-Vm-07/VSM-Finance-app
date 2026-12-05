-- 005 · Repayment method, ledger and borrower visibility after a branch
--       transfer, loan-history closure on pull, and the borrower/loan upsert
--       endpoint.

-- ---------------------------------------------------------------- repayment method
-- The loan engine supports FLAT and INTEREST_ONLY; the method decides the
-- schedule, so it is part of the loan's terms. Existing rows were FLAT.
create type public.repayment_method as enum ('FLAT', 'INTEREST_ONLY');
alter table public.loans add column repayment_method public.repayment_method not null default 'FLAT';

-- ---------------------------------------------------------------- ledger visibility
-- Ledger rows keep the branch they were written in (immutable), but who may
-- READ a loan's history must follow the loan's CURRENT branch. Otherwise a
-- transferred loan arrives at its new branch without its history and every
-- device there fails the chain check.
drop policy ledger_select on public.ledger_entries;
create policy ledger_select on public.ledger_entries for select to authenticated
  using (
    exists (
      select 1 from public.loans l
       where l.id = ledger_entries.loan_id
         and l.org_id = ledger_entries.org_id
         and app.can_see_branch(l.org_id, l.branch_id)
    )
  );

-- A borrower stays in the branch that enrolled them, but must be readable
-- wherever one of their loans is (the device needs the loan's parent row).
drop policy borrowers_select on public.borrowers;
create policy borrowers_select on public.borrowers for select to authenticated
  using (
    app.can_see_branch(org_id, branch_id)
    or exists (
      select 1 from public.loans l
       where l.borrower_id = borrowers.id
         and l.org_id = borrowers.org_id
         and app.can_see_branch(l.org_id, l.branch_id)
    )
  );

-- ---------------------------------------------------------------- wire format
create or replace function app.sync_loan_json(l public.loans)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id, 'org_id', l.org_id, 'branch_id', l.branch_id, 'borrower_id', l.borrower_id, 'loan_no', l.loan_no,
    'frequency', l.frequency, 'repayment_method', l.repayment_method,
    'principal_minor', l.principal_minor, 'interest_minor', l.interest_minor,
    'installment_minor', l.installment_minor, 'installments_count', l.installments_count,
    'start_date', to_char(l.start_date, 'YYYY-MM-DD'), 'first_due_date', to_char(l.first_due_date, 'YYYY-MM-DD'),
    'grace_days', l.grace_days, 'skip_sundays', l.skip_sundays, 'status', l.status,
    'assigned_agent_id', l.assigned_agent_id, 'closed_at', app.sync_ts(l.closed_at),
    'created_by', l.created_by, 'device_id', l.device_id,
    'created_at', app.sync_ts(l.created_at), 'updated_at', app.sync_ts(l.updated_at),
    'row_version', l.row_version, 'server_seq', l.server_seq)
$$;

-- ---------------------------------------------------------------- pull: loan history closure
-- A loan that enters a device's view (created, edited or TRANSFERRED into a
-- branch it can see) may have history older than that device's watermark.
-- For every loan in the page, `deps` therefore also carries the loan's ledger
-- entries at or below the watermark. The device skips entries it already
-- holds (same hash) and refuses any that differ.
create or replace function public.sync_pull(p_org uuid, p_after bigint, p_limit integer default 500)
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
  ),
  dep_history as (
    select e.* from public.ledger_entries e
     where e.org_id = p_org
       and e.server_seq <= p_after
       and e.loan_id in (select id from page where entity = 'loan')
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object('entity', entity, 'seq', seq, 'data', data) order by seq) from page), '[]'::jsonb),
    'deps', coalesce((
       select jsonb_agg(d order by ord, k1, k2) from (
         select 1 as ord, null::uuid as k1, 0 as k2, jsonb_build_object('entity', 'branch', 'data', app.sync_branch_json(b)) as d from dep_branches b
         union all select 2, null, 0, jsonb_build_object('entity', 'borrower', 'data', app.sync_borrower_json(r)) from dep_borrowers r
         union all select 3, null, 0, jsonb_build_object('entity', 'loan', 'data', app.sync_loan_json(l)) from dep_loans l
         union all select 4, h.loan_id, h.chain_index, jsonb_build_object('entity', 'ledger_entry', 'data', app.sync_entry_json(h)) from dep_history h
       ) x), '[]'::jsonb),
    'max_seq', coalesce((select max(seq) from page), p_after),
    'has_more', (select count(*) from page) = v_limit
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------- upsert
-- Idempotency store access. SECURITY DEFINER because app.sync_mutations has
-- RLS on and no policies. Both functions authorise first: the caller must be
-- an active member of the org, and only their own mutations are visible.
create function app.find_mutation(p_org uuid, p_cmid uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select m.result from app.sync_mutations m
   where app.is_member(p_org)
     and m.org_id = p_org and m.client_mutation_id = p_cmid and m.user_id = auth.uid()
$$;

create function app.record_mutation(p_org uuid, p_cmid uuid, p_device uuid, p_entity text, p_entity_id uuid, p_result jsonb)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_member(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into app.sync_mutations (org_id, client_mutation_id, device_id, user_id, entity, entity_id, result)
  values (p_org, p_cmid, p_device, auth.uid(), p_entity, p_entity_id, p_result);
end;
$$;

-- Item: { client_mutation_id, entity: 'borrower'|'loan', base_version: int|null, data: {row, snake_case} }
--   base_version null → INSERT (row_version starts at 1, created_by must be the caller)
--   base_version n    → UPDATE of the mutable columns only, if the server row is still at version n
-- Result per item, in input order:
--   APPLIED    → row_version, server_seq
--   DUPLICATE  → the stored result of this client_mutation_id (lost acknowledgement)
--   CONFLICT   → server: the current row (version moved, or the row is not visible/absent for an update)
--   REJECTED   → code + message (42501 carries "forbidden" only)
-- Mutable on UPDATE — borrowers: display_name, occupation, native_place, address, phone, notes, deleted_at, updated_at
--                     loans: grace_days, assigned_agent_id, status, closed_at, updated_at
-- Everything else (ids, org, branch, terms, authorship) is fixed after insert.
create function public.sync_upsert(p_items jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_out     jsonb := '[]'::jsonb;
  v_item    jsonb;
  v_data    jsonb;
  v_entity  text;
  v_cmid    uuid;
  v_base    integer;
  v_prev    jsonb;
  v_res     jsonb;
  v_b       public.borrowers;
  v_l       public.loans;
  v_key     jsonb;
  v_state   text;
  v_msg     text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'upsert batch must be a JSON array of at most 200 items' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_entity := v_item->>'entity';
    v_data   := v_item->'data';
    v_key    := jsonb_build_object('client_mutation_id', v_item->'client_mutation_id', 'entity', v_entity,
                                   'id', v_data->'id');
    begin
      v_cmid := (v_item->>'client_mutation_id')::uuid;
      v_base := (v_item->>'base_version')::integer;
      if v_entity not in ('borrower', 'loan') or jsonb_typeof(v_data) <> 'object' or v_cmid is null then
        raise exception 'malformed item' using errcode = 'VSM04';
      end if;

      v_prev := app.find_mutation((v_data->>'org_id')::uuid, v_cmid);
      if v_prev is not null then
        v_out := v_out || (v_key || v_prev || jsonb_build_object('status', 'DUPLICATE'));
        continue;
      end if;

      if v_entity = 'borrower' then
        v_b := jsonb_populate_record(null::public.borrowers, v_data - 'server_seq' - 'row_version');
        if v_base is null then
          v_b.row_version := 1;
          insert into public.borrowers values (v_b.*) returning * into v_b;
        else
          if not app.can_manage_branch(v_b.org_id, v_b.branch_id) then
            raise exception 'forbidden' using errcode = '42501';
          end if;
          update public.borrowers set
            display_name = v_b.display_name, occupation = v_b.occupation, native_place = v_b.native_place,
            address = v_b.address, phone = v_b.phone, notes = v_b.notes, deleted_at = v_b.deleted_at,
            updated_at = v_b.updated_at
           where id = v_b.id and org_id = v_b.org_id and row_version = v_base
          returning * into v_b;
          if not found then
            v_out := v_out || (v_key || jsonb_build_object('status', 'CONFLICT', 'server',
              (select app.sync_borrower_json(r) from public.borrowers r where r.id = (v_data->>'id')::uuid)));
            continue;
          end if;
        end if;
        v_res := jsonb_build_object('row_version', v_b.row_version, 'server_seq', v_b.server_seq);
        perform app.record_mutation(v_b.org_id, v_cmid, v_b.device_id, 'borrower', v_b.id, v_res);
      else
        v_l := jsonb_populate_record(null::public.loans, v_data - 'server_seq' - 'row_version');
        if v_base is null then
          v_l.row_version := 1;
          insert into public.loans values (v_l.*) returning * into v_l;
        else
          if not app.can_manage_branch(v_l.org_id, v_l.branch_id) then
            raise exception 'forbidden' using errcode = '42501';
          end if;
          update public.loans set
            grace_days = v_l.grace_days, assigned_agent_id = v_l.assigned_agent_id, status = v_l.status,
            closed_at = v_l.closed_at, updated_at = v_l.updated_at
           where id = v_l.id and org_id = v_l.org_id and row_version = v_base
          returning * into v_l;
          if not found then
            v_out := v_out || (v_key || jsonb_build_object('status', 'CONFLICT', 'server',
              (select app.sync_loan_json(x) from public.loans x where x.id = (v_data->>'id')::uuid)));
            continue;
          end if;
        end if;
        v_res := jsonb_build_object('row_version', v_l.row_version, 'server_seq', v_l.server_seq);
        perform app.record_mutation(v_l.org_id, v_cmid, v_l.device_id, 'loan', v_l.id, v_res);
      end if;
      v_out := v_out || (v_key || v_res || jsonb_build_object('status', 'APPLIED'));
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
      if v_state = '42501' then
        v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', '42501', 'message', 'forbidden'));
      else
        v_out := v_out || (v_key || jsonb_build_object('status', 'REJECTED', 'code', v_state, 'message', v_msg));
      end if;
    end;
  end loop;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------- privileges
revoke all on function app.find_mutation(uuid, uuid), app.record_mutation(uuid, uuid, uuid, text, uuid, jsonb) from public;
grant execute on function app.find_mutation(uuid, uuid), app.record_mutation(uuid, uuid, uuid, text, uuid, jsonb) to authenticated;
revoke all on function public.sync_upsert(jsonb) from public, anon;
grant execute on function public.sync_upsert(jsonb) to authenticated;
revoke all on function public.sync_pull(uuid, bigint, integer) from public, anon;
grant execute on function public.sync_pull(uuid, bigint, integer) to authenticated;

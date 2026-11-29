-- VSM Finance: integrity triggers.
--
--  1. Per-org, commit-ordered server_seq for delta sync.
--  2. Append-only ledger: UPDATE / DELETE / TRUNCATE are refused for every role.
--  3. Server-side re-derivation of the SHA-256 hash chain on every insert.
--  4. Reversal rules (one per entry, mirror amounts, agent same-day own-entry only).
--  5. Last-owner guard on memberships.
--  6. Generic row audit trail (itself append-only).
--
-- Custom SQLSTATEs (the sync client branches on these):
--   VSM01 chain conflict   (stale chain_index / prev_hash: client must rebase)
--   VSM02 hash mismatch    (entry_hash does not match canonical content: reject)
--   VSM03 append-only      (attempt to modify immutable rows)
--   VSM04 invalid entry    (reversal/adjustment/payment business-rule violation)
--   VSM05 forbidden        (role does not allow this ledger operation)

-- ---------------------------------------------------------------- 1. sync sequence
create function app.next_sync_seq(p_org uuid)
returns bigint
language plpgsql volatile security definer set search_path = ''
as $$
declare v bigint;
begin
  update app.org_sync_counters set last_seq = last_seq + 1
   where org_id = p_org
  returning last_seq into v;
  if v is null then
    raise exception 'no sync counter for org %', p_org using errcode = 'VSM04';
  end if;
  return v;
end;
$$;

create function app.assign_server_seq()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.server_seq := app.next_sync_seq(new.org_id);
  return new;
end;
$$;

create function app.touch_row()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_table_name in ('borrowers', 'loans') then
    -- updated_at is the device's wall clock for offline edits; the server
    -- orders concurrent edits by row_version, not by client clocks.
    new.row_version := old.row_version + 1;
  else
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger b10_touch before update on public.orgs
  for each row execute function app.touch_row();
create trigger b10_touch before update on public.branches
  for each row execute function app.touch_row();
create trigger b10_touch before update on public.memberships
  for each row execute function app.touch_row();
create trigger b10_touch before update on public.borrowers
  for each row execute function app.touch_row();
create trigger b10_touch before update on public.loans
  for each row execute function app.touch_row();

-- Trigger order is alphabetical: b10 touch -> b90 seq (seq last, after validation).
create trigger b90_server_seq before insert or update on public.branches
  for each row execute function app.assign_server_seq();
create trigger b90_server_seq before insert or update on public.memberships
  for each row execute function app.assign_server_seq();
create trigger b90_server_seq before insert or update on public.borrowers
  for each row execute function app.assign_server_seq();
create trigger b90_server_seq before insert or update on public.loans
  for each row execute function app.assign_server_seq();

-- ---------------------------------------------------------------- 2. append-only
create function app.refuse_mutation()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, tg_op
    using errcode = 'VSM03',
          hint = 'Post a REVERSAL or ADJUSTMENT entry linked by parent_txn_id instead.';
end;
$$;

create trigger a00_append_only before update or delete on public.ledger_entries
  for each row execute function app.refuse_mutation();
create trigger a00_append_only_truncate before truncate on public.ledger_entries
  for each statement execute function app.refuse_mutation();

-- ---------------------------------------------------------------- 3. hash chain
-- Must stay byte-identical to canonicalLedgerString() in packages/shared/src/ledger.ts.
create function app.ledger_escape(p text)
returns text
language sql immutable set search_path = ''
as $$
  select replace(replace(coalesce(p, ''), '%', '%25'), '|', '%7C')
$$;

create function app.ledger_canonical(e public.ledger_entries)
returns text
language sql immutable set search_path = ''
as $$
  select concat_ws('|',
    'vsm-ledger-v1',
    e.org_id::text,
    e.branch_id::text,
    e.loan_id::text,
    e.id::text,
    e.chain_index::text,
    e.kind::text,
    e.direction::text,
    e.amount_minor::text,
    e.principal_minor::text,
    e.interest_minor::text,
    coalesce(e.mode::text, ''),
    to_char(e.value_date, 'YYYY-MM-DD'),
    to_char(e.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    coalesce(e.parent_txn_id::text, ''),
    app.ledger_escape(e.reason),
    app.ledger_escape(e.receipt_no),
    e.collector_id::text,
    e.device_id::text,
    e.client_mutation_id::text,
    e.prev_hash::text
  )
$$;

create function app.ledger_hash(e public.ledger_entries)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(app.ledger_canonical(e), 'UTF8')), 'hex')
$$;

create function app.ledger_before_insert()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_loan      public.loans;
  v_head      record;
  v_parent    public.ledger_entries;
  v_expected  integer;
  v_prev      text;
  v_role      public.app_role;
  v_today     date;
begin
  -- Authorise FIRST. BEFORE triggers run before RLS WITH CHECK is evaluated, so
  -- without this a foreign tenant's insert would reach the lookups below and
  -- learn from the error (loan exists, current chain head hash). These rules
  -- mirror policy ledger_insert; RLS still re-checks after the trigger.
  -- auth.uid() is null only for trusted server roles (service_role, migrations).
  if auth.uid() is not null and not (
       new.collector_id = auth.uid()
       and app.device_ok(new.org_id, new.device_id)
       and app.can_see_branch(new.org_id, new.branch_id)
       and (new.kind in ('PAYMENT', 'REVERSAL') or app.can_manage_branch(new.org_id, new.branch_id))
     ) then
    raise exception 'new row violates row-level security policy for table "ledger_entries"'
      using errcode = '42501';
  end if;

  -- Lock the loan row: serialises chain appends per loan across concurrent pushes.
  select * into v_loan from public.loans
   where id = new.loan_id and org_id = new.org_id
   for update;
  if not found then
    raise exception 'loan % not found in org', new.loan_id using errcode = 'VSM04';
  end if;
  if new.branch_id <> v_loan.branch_id then
    raise exception 'entry branch does not match loan branch' using errcode = 'VSM04';
  end if;

  select chain_index, entry_hash into v_head
    from public.ledger_entries
   where loan_id = new.loan_id
   order by chain_index desc
   limit 1;
  v_expected := coalesce(v_head.chain_index + 1, 0);
  v_prev := coalesce(v_head.entry_hash::text, repeat('0', 64));

  if new.chain_index <> v_expected or new.prev_hash::text <> v_prev then
    raise exception 'chain conflict on loan %', new.loan_id
      using errcode = 'VSM01',
            detail = json_build_object('expected_index', v_expected, 'expected_prev_hash', v_prev)::text;
  end if;

  if new.entry_hash::text <> app.ledger_hash(new) then
    raise exception 'entry_hash does not match entry content' using errcode = 'VSM02';
  end if;

  if new.kind = 'PAYMENT' and v_loan.status <> 'ACTIVE' then
    raise exception 'loan % is %, payments are not accepted', v_loan.loan_no, v_loan.status
      using errcode = 'VSM04';
  end if;

  v_role := app.member_role(new.org_id);

  if new.kind = 'REVERSAL' then
    select * into v_parent from public.ledger_entries where id = new.parent_txn_id;
    if not found or v_parent.loan_id <> new.loan_id then
      raise exception 'reversal parent must be an entry of the same loan' using errcode = 'VSM04';
    end if;
    if v_parent.kind = 'REVERSAL' then
      raise exception 'a reversal cannot be reversed; post a new entry instead' using errcode = 'VSM04';
    end if;
    if new.direction = v_parent.direction
       or new.amount_minor <> v_parent.amount_minor
       or new.principal_minor <> v_parent.principal_minor
       or new.interest_minor <> v_parent.interest_minor then
      raise exception 'reversal must mirror its parent exactly' using errcode = 'VSM04';
    end if;
    if v_role = 'COLLECTION_AGENT' then
      select (now() at time zone o.time_zone)::date into v_today from public.orgs o where o.id = new.org_id;
      if v_parent.collector_id <> auth.uid() or v_parent.value_date <> v_today then
        raise exception 'agents may only reverse their own entries on the same day'
          using errcode = 'VSM05';
      end if;
    end if;
  elsif new.parent_txn_id is not null then
    select * into v_parent from public.ledger_entries where id = new.parent_txn_id;
    if not found or v_parent.loan_id <> new.loan_id then
      raise exception 'linked entry must belong to the same loan' using errcode = 'VSM04';
    end if;
  end if;

  new.received_at := now();
  new.server_seq := app.next_sync_seq(new.org_id);
  return new;
end;
$$;

create trigger a10_verify_chain before insert on public.ledger_entries
  for each row execute function app.ledger_before_insert();

-- Full server-side recomputation of one loan's chain (for audits / dashboards).
create function app.verify_loan_chain(p_loan uuid)
returns table (ok boolean, length integer, broken_at integer, reason text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  r       public.ledger_entries;
  v_prev  text := repeat('0', 64);
  v_i     integer := 0;
  v_org   uuid;
  v_br    uuid;
begin
  select l.org_id, l.branch_id into v_org, v_br from public.loans l where l.id = p_loan;
  if v_org is null or not app.can_see_branch(v_org, v_br) then
    raise exception 'loan not found' using errcode = 'VSM05';
  end if;
  for r in select * from public.ledger_entries where loan_id = p_loan order by chain_index loop
    if r.chain_index <> v_i then
      return query select false, v_i, v_i, 'INDEX_GAP'; return;
    end if;
    if r.prev_hash::text <> v_prev then
      return query select false, v_i, v_i, 'PREV_HASH_MISMATCH'; return;
    end if;
    if r.entry_hash::text <> app.ledger_hash(r) then
      return query select false, v_i, v_i, 'ENTRY_HASH_MISMATCH'; return;
    end if;
    v_prev := r.entry_hash::text;
    v_i := v_i + 1;
  end loop;
  return query select true, v_i, null::integer, null::text;
end;
$$;

-- ---------------------------------------------------------------- 5. last owner
create function app.keep_an_owner()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'OWNER' and old.active
     and (tg_op = 'DELETE' or new.role <> 'OWNER' or not new.active)
     and not exists (
       select 1 from public.memberships m
        where m.org_id = old.org_id and m.role = 'OWNER' and m.active and m.id <> old.id
     ) then
    raise exception 'an organization must keep at least one active owner' using errcode = 'VSM04';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger a05_keep_owner before update or delete on public.memberships
  for each row execute function app.keep_an_owner();

-- ---------------------------------------------------------------- 6. audit trail
create function app.audit_row()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  j   jsonb;
  oj  jsonb;
begin
  if tg_op = 'DELETE' then j := to_jsonb(old); else j := to_jsonb(new); end if;
  if tg_op <> 'INSERT' then oj := to_jsonb(old); end if;
  insert into public.audit_log (org_id, actor_id, table_name, row_id, action, old_row, new_row)
  values (
    coalesce((j ->> 'org_id')::uuid, (j ->> 'id')::uuid),
    auth.uid(),
    tg_table_name,
    (j ->> 'id')::uuid,
    tg_op,
    oj,
    case when tg_op = 'DELETE' then null else j end
  );
  return null;
end;
$$;

create trigger z90_audit after insert or update or delete on public.orgs
  for each row execute function app.audit_row();
create trigger z90_audit after insert or update or delete on public.branches
  for each row execute function app.audit_row();
create trigger z90_audit after insert or update or delete on public.memberships
  for each row execute function app.audit_row();
create trigger z90_audit after insert or update or delete on public.devices
  for each row execute function app.audit_row();
create trigger z90_audit after insert or update or delete on public.borrowers
  for each row execute function app.audit_row();
create trigger z90_audit after insert or update or delete on public.loans
  for each row execute function app.audit_row();

create trigger a00_append_only before update or delete on public.audit_log
  for each row execute function app.refuse_mutation();
create trigger a00_append_only_truncate before truncate on public.audit_log
  for each statement execute function app.refuse_mutation();

-- ---------------------------------------------------------------- privileges
revoke all on all functions in schema app from public;
grant execute on function
  app.member_role(uuid), app.is_member(uuid), app.can_see_branch(uuid, uuid),
  app.can_manage_branch(uuid, uuid), app.device_ok(uuid, uuid),
  app.verify_loan_chain(uuid)
to authenticated;

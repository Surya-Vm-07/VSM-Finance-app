-- VSM Finance: row-level security and role-based access.
--
-- Access model
--   OWNER             everything in the org, all branches.
--   BRANCH_MANAGER    read/write borrowers & loans of their branch, all ledger
--                     kinds, add collection agents to their branch.
--   COLLECTION_AGENT  read their branch, record PAYMENTs, reverse only their
--                     own same-day entries (enforced in 003 trigger).
--
-- Every helper below is SECURITY DEFINER with an empty search_path so it can
-- read memberships without recursing into RLS and cannot be hijacked by a
-- caller-controlled search_path.

-- ---------------------------------------------------------------- helpers
create function app.member_role(p_org uuid)
returns public.app_role
language sql stable security definer set search_path = ''
as $$
  select m.role
  from public.memberships m
  where m.org_id = p_org and m.user_id = auth.uid() and m.active
$$;

create function app.is_member(p_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = auth.uid() and m.active
  )
$$;

create function app.can_see_branch(p_org uuid, p_branch uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = auth.uid() and m.active
      and (m.role = 'OWNER' or m.branch_id = p_branch)
  )
$$;

create function app.can_manage_branch(p_org uuid, p_branch uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = auth.uid() and m.active
      and (m.role = 'OWNER' or (m.role = 'BRANCH_MANAGER' and m.branch_id = p_branch))
  )
$$;

-- The device must be registered to the calling user and not revoked.
-- Revoking a lost phone in the console therefore stops its queued writes.
create function app.device_ok(p_org uuid, p_device uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.devices d
    where d.id = p_device and d.org_id = p_org
      and d.user_id = auth.uid() and d.revoked_at is null
  )
$$;

revoke all on all functions in schema app from public;
grant usage on schema app to authenticated;
grant execute on function
  app.member_role(uuid), app.is_member(uuid), app.can_see_branch(uuid, uuid),
  app.can_manage_branch(uuid, uuid), app.device_ok(uuid, uuid)
to authenticated;

-- ---------------------------------------------------------------- privileges
-- Supabase grants broad table privileges to anon/authenticated by default.
-- Start from nothing and grant only what the policies below are written for.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all tables in schema app from anon, authenticated;

grant select, update                 on public.orgs           to authenticated;
grant select, insert, update, delete on public.branches       to authenticated;
grant select, insert, update, delete on public.memberships    to authenticated;
grant select, insert, update         on public.devices        to authenticated;
grant select, insert, update         on public.borrowers      to authenticated;
grant select, insert, update         on public.loans          to authenticated;
grant select, insert                 on public.ledger_entries to authenticated;
grant select                         on public.audit_log      to authenticated;

alter table public.orgs           enable row level security;
alter table public.branches       enable row level security;
alter table public.memberships    enable row level security;
alter table public.devices        enable row level security;
alter table public.borrowers      enable row level security;
alter table public.loans          enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.audit_log      enable row level security;
alter table app.org_sync_counters enable row level security;
alter table app.sync_mutations    enable row level security;

-- ---------------------------------------------------------------- orgs
create policy orgs_select on public.orgs for select to authenticated
  using (app.is_member(id));
create policy orgs_update on public.orgs for update to authenticated
  using (app.member_role(id) = 'OWNER')
  with check (app.member_role(id) = 'OWNER');

-- ---------------------------------------------------------------- branches
create policy branches_select on public.branches for select to authenticated
  using (app.can_see_branch(org_id, id));
create policy branches_insert on public.branches for insert to authenticated
  with check (app.member_role(org_id) = 'OWNER');
create policy branches_update on public.branches for update to authenticated
  using (app.member_role(org_id) = 'OWNER')
  with check (app.member_role(org_id) = 'OWNER');
create policy branches_delete on public.branches for delete to authenticated
  using (app.member_role(org_id) = 'OWNER');

-- ---------------------------------------------------------------- memberships
create policy memberships_select on public.memberships for select to authenticated
  using (
    user_id = auth.uid()
    or app.member_role(org_id) = 'OWNER'
    or (app.member_role(org_id) = 'BRANCH_MANAGER' and app.can_see_branch(org_id, branch_id))
  );
create policy memberships_owner_write on public.memberships for all to authenticated
  using (app.member_role(org_id) = 'OWNER')
  with check (app.member_role(org_id) = 'OWNER');
-- Managers may add/edit/remove collection agents in their own branch only.
create policy memberships_manager_agents on public.memberships for all to authenticated
  using (
    role = 'COLLECTION_AGENT'
    and app.member_role(org_id) = 'BRANCH_MANAGER'
    and app.can_manage_branch(org_id, branch_id)
  )
  with check (
    role = 'COLLECTION_AGENT'
    and app.member_role(org_id) = 'BRANCH_MANAGER'
    and app.can_manage_branch(org_id, branch_id)
  );

-- ---------------------------------------------------------------- devices
create policy devices_select on public.devices for select to authenticated
  using (user_id = auth.uid() or app.member_role(org_id) = 'OWNER');
create policy devices_register on public.devices for insert to authenticated
  with check (user_id = auth.uid() and app.is_member(org_id) and revoked_at is null);
-- Only owners update devices (revocation). Heartbeats go through the sync RPC.
create policy devices_owner_update on public.devices for update to authenticated
  using (app.member_role(org_id) = 'OWNER')
  with check (app.member_role(org_id) = 'OWNER');

-- ---------------------------------------------------------------- borrowers
create policy borrowers_select on public.borrowers for select to authenticated
  using (app.can_see_branch(org_id, branch_id));
create policy borrowers_insert on public.borrowers for insert to authenticated
  with check (
    app.can_manage_branch(org_id, branch_id)
    and created_by = auth.uid()
    and app.device_ok(org_id, device_id)
  );
create policy borrowers_update on public.borrowers for update to authenticated
  using (app.can_manage_branch(org_id, branch_id))
  with check (app.can_manage_branch(org_id, branch_id));

-- ---------------------------------------------------------------- loans
create policy loans_select on public.loans for select to authenticated
  using (app.can_see_branch(org_id, branch_id));
create policy loans_insert on public.loans for insert to authenticated
  with check (
    app.can_manage_branch(org_id, branch_id)
    and created_by = auth.uid()
    and app.device_ok(org_id, device_id)
  );
create policy loans_update on public.loans for update to authenticated
  using (app.can_manage_branch(org_id, branch_id))
  with check (app.can_manage_branch(org_id, branch_id));

-- ---------------------------------------------------------------- ledger
-- SELECT and INSERT only. There is deliberately no UPDATE or DELETE policy
-- (and no grant); 003 adds a trigger that refuses them even for the owner role.
create policy ledger_select on public.ledger_entries for select to authenticated
  using (app.can_see_branch(org_id, branch_id));
create policy ledger_insert on public.ledger_entries for insert to authenticated
  with check (
    collector_id = auth.uid()
    and app.device_ok(org_id, device_id)
    and app.can_see_branch(org_id, branch_id)
    and (kind in ('PAYMENT', 'REVERSAL') or app.can_manage_branch(org_id, branch_id))
  );

-- ---------------------------------------------------------------- audit
create policy audit_owner_select on public.audit_log for select to authenticated
  using (app.member_role(org_id) = 'OWNER');

-- app.org_sync_counters and app.sync_mutations have RLS on and no policies:
-- only SECURITY DEFINER functions touch them.

-- ---------------------------------------------------------------- onboarding RPC
-- Creates an org, its first branch, its sync counter and the caller's OWNER
-- membership atomically. A signed-in user can own at most 5 orgs.
create function public.create_organization(
  p_name text,
  p_branch_name text,
  p_branch_code text,
  p_display_name text
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if (select count(*) from public.memberships m where m.user_id = v_uid and m.role = 'OWNER') >= 5 then
    raise exception 'organization limit reached' using errcode = '54000';
  end if;

  insert into public.orgs (name) values (btrim(p_name)) returning id into v_org;
  insert into app.org_sync_counters (org_id) values (v_org);
  insert into public.branches (org_id, name, code)
    values (v_org, btrim(p_branch_name), upper(btrim(p_branch_code)));
  insert into public.memberships (org_id, user_id, role, branch_id, display_name)
    values (v_org, v_uid, 'OWNER', null, btrim(p_display_name));
  return v_org;
end;
$$;

revoke all on function public.create_organization(text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text) to authenticated;

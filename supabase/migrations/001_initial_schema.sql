-- VSM Finance: multi-tenant schema.
--
-- Conventions
--  * Every tenant table carries org_id and is isolated by RLS (002_rls_policies.sql).
--  * Money is bigint minor units (paise). No numeric/float money columns exist.
--  * Primary keys are client-generated UUIDv7 so rows can be created offline.
--  * server_seq is a per-org, commit-ordered sync watermark (see app.next_sync_seq).
--  * ledger_entries is append-only and hash-chained per loan (003_audit_triggers.sql).

create schema if not exists app;
revoke all on schema app from public;

-- ---------------------------------------------------------------- enums
create type public.app_role as enum ('OWNER', 'BRANCH_MANAGER', 'COLLECTION_AGENT');
create type public.loan_frequency as enum ('DAILY', 'WEEKLY', 'MONTHLY', 'BULLET');
create type public.loan_status as enum ('ACTIVE', 'CLOSED', 'WRITTEN_OFF', 'CANCELLED');
create type public.ledger_kind as enum ('PAYMENT', 'REVERSAL', 'ADJUSTMENT');
create type public.ledger_direction as enum ('CREDIT', 'DEBIT');
create type public.payment_mode as enum ('CASH', 'UPI', 'BANK');

-- ---------------------------------------------------------------- tenancy
create table public.orgs (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 1 and 120),
  country_code  text not null default '91' check (country_code ~ '^[0-9]{1,4}$'),
  currency      text not null default 'INR' check (currency = 'INR'),
  time_zone     text not null default 'Asia/Kolkata',
  settings      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- One row per org; UPDATE ... RETURNING takes a row lock held until commit, so
-- sequence numbers handed out for one org are always in commit order. That is
-- what makes "pull everything with server_seq > watermark" lossless.
create table app.org_sync_counters (
  org_id    uuid primary key references public.orgs (id) on delete cascade,
  last_seq  bigint not null default 0
);

create table public.branches (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  code        text not null check (code ~ '^[A-Z0-9_-]{1,16}$'),
  city        text check (char_length(city) <= 120),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  server_seq  bigint not null default 0,
  unique (org_id, code),
  unique (org_id, id)
);

create table public.memberships (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          public.app_role not null,
  branch_id     uuid,
  display_name  text not null check (char_length(display_name) between 1 and 120),
  phone         text check (phone ~ '^[0-9]{11,15}$'),
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  server_seq    bigint not null default 0,
  unique (org_id, user_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  -- Managers and agents are always tied to a branch; owners see every branch.
  check ((role = 'OWNER') = (branch_id is null))
);

create table public.devices (
  id            uuid primary key,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  label         text not null check (char_length(label) between 1 and 120),
  platform      text not null check (platform in ('android', 'ios', 'web')),
  app_version   text,
  last_seen_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  unique (org_id, id)
);

-- ---------------------------------------------------------------- lending
create table public.borrowers (
  id            uuid primary key,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  branch_id     uuid not null,
  display_name  text not null check (char_length(display_name) between 1 and 120),
  occupation    text check (char_length(occupation) <= 120),
  native_place  text check (char_length(native_place) <= 120),
  address       text check (char_length(address) <= 300),
  phone         text check (phone ~ '^[0-9]{11,15}$'),
  notes         text check (char_length(notes) <= 1000),
  created_by    uuid not null references auth.users (id),
  device_id     uuid not null,
  created_at    timestamptz not null,
  updated_at    timestamptz not null,
  deleted_at    timestamptz,
  row_version   integer not null default 1,
  server_seq    bigint not null default 0,
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, device_id) references public.devices (org_id, id)
);

create table public.loans (
  id                  uuid primary key,
  org_id              uuid not null references public.orgs (id) on delete cascade,
  branch_id           uuid not null,
  borrower_id         uuid not null,
  loan_no             text not null check (loan_no ~ '^[A-Za-z0-9_-]{1,20}$'),
  frequency           public.loan_frequency not null,
  principal_minor     bigint not null check (principal_minor > 0 and principal_minor <= 1000000000000),
  interest_minor      bigint not null default 0 check (interest_minor >= 0 and interest_minor <= 1000000000000),
  installment_minor   bigint not null check (installment_minor > 0),
  installments_count  integer not null check (installments_count between 1 and 3660),
  start_date          date not null,
  first_due_date      date not null,
  grace_days          integer not null default 0 check (grace_days between 0 and 60),
  skip_sundays        boolean not null default true,
  status              public.loan_status not null default 'ACTIVE',
  assigned_agent_id   uuid references auth.users (id),
  closed_at           timestamptz,
  created_by          uuid not null references auth.users (id),
  device_id           uuid not null,
  created_at          timestamptz not null,
  updated_at          timestamptz not null,
  row_version         integer not null default 1,
  server_seq          bigint not null default 0,
  unique (org_id, loan_no),
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, borrower_id) references public.borrowers (org_id, id),
  foreign key (org_id, device_id) references public.devices (org_id, id),
  check (first_due_date >= start_date),
  check (installment_minor <= principal_minor + interest_minor)
);

create table public.ledger_entries (
  id                  uuid primary key,
  org_id              uuid not null references public.orgs (id),
  branch_id           uuid not null,
  loan_id             uuid not null,
  chain_index         integer not null check (chain_index >= 0),
  kind                public.ledger_kind not null,
  direction           public.ledger_direction not null,
  amount_minor        bigint not null check (amount_minor > 0 and amount_minor <= 1000000000000),
  principal_minor     bigint not null check (principal_minor >= 0),
  interest_minor      bigint not null check (interest_minor >= 0),
  mode                public.payment_mode,
  receipt_no          text check (char_length(receipt_no) <= 40),
  value_date          date not null,
  occurred_at         timestamptz not null,
  parent_txn_id       uuid references public.ledger_entries (id),
  reason              text check (char_length(reason) <= 500),
  gps_lat             double precision check (gps_lat between -90 and 90),
  gps_lng             double precision check (gps_lng between -180 and 180),
  gps_accuracy_m      real check (gps_accuracy_m >= 0),
  collector_id        uuid not null references auth.users (id),
  device_id           uuid not null,
  client_mutation_id  uuid not null,
  prev_hash           char(64) not null check (prev_hash ~ '^[0-9a-f]{64}$'),
  entry_hash          char(64) not null check (entry_hash ~ '^[0-9a-f]{64}$'),
  received_at         timestamptz not null default now(),
  server_seq          bigint not null default 0,
  unique (org_id, client_mutation_id),
  unique (loan_id, chain_index),
  unique (entry_hash),
  -- branch_id is the loan's branch at the time of the entry (checked by trigger),
  -- so a later branch transfer of the loan never has to touch immutable history.
  foreign key (org_id, loan_id) references public.loans (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, device_id) references public.devices (org_id, id),
  check (principal_minor + interest_minor = amount_minor),
  -- The canonical hash uses millisecond precision; refuse anything finer.
  check (occurred_at = date_trunc('milliseconds', occurred_at)),
  check (kind <> 'PAYMENT' or (direction = 'CREDIT' and mode is not null and parent_txn_id is null)),
  check (kind <> 'REVERSAL' or (parent_txn_id is not null and reason is not null and char_length(reason) >= 3)),
  check (kind <> 'ADJUSTMENT' or (reason is not null and char_length(reason) >= 3)),
  check ((gps_lat is null) = (gps_lng is null))
);

-- At most one reversal per entry, enforced by the database, not the app.
create unique index ledger_one_reversal_per_parent
  on public.ledger_entries (parent_txn_id) where kind = 'REVERSAL';

-- ---------------------------------------------------------------- sync bookkeeping
-- Idempotency record for non-ledger mutations (ledger rows carry their own
-- client_mutation_id unique key). A retried push returns the stored result.
create table app.sync_mutations (
  org_id              uuid not null references public.orgs (id) on delete cascade,
  client_mutation_id  uuid not null,
  device_id           uuid not null,
  user_id             uuid not null,
  entity              text not null,
  entity_id           uuid not null,
  result              jsonb not null,
  processed_at        timestamptz not null default now(),
  primary key (org_id, client_mutation_id)
);

-- ---------------------------------------------------------------- audit
create table public.audit_log (
  id          bigint generated always as identity primary key,
  org_id      uuid not null,
  actor_id    uuid,
  table_name  text not null,
  row_id      uuid not null,
  action      text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_row     jsonb,
  new_row     jsonb,
  at          timestamptz not null default now()
);

-- ---------------------------------------------------------------- indexes
create index branches_org_seq on public.branches (org_id, server_seq);
create index memberships_user on public.memberships (user_id) where active;
create index memberships_org_seq on public.memberships (org_id, server_seq);
create index devices_user on public.devices (user_id);
create index borrowers_org_seq on public.borrowers (org_id, server_seq);
create index borrowers_branch_name on public.borrowers (org_id, branch_id, lower(display_name));
create index borrowers_phone on public.borrowers (org_id, phone) where phone is not null;
create index loans_org_seq on public.loans (org_id, server_seq);
create index loans_branch_status on public.loans (org_id, branch_id, status);
create index loans_borrower on public.loans (org_id, borrower_id);
create index loans_agent on public.loans (assigned_agent_id) where assigned_agent_id is not null;
create index ledger_org_seq on public.ledger_entries (org_id, server_seq);
create index ledger_loan_chain on public.ledger_entries (loan_id, chain_index desc);
create index ledger_branch_value_date on public.ledger_entries (org_id, branch_id, value_date);
create index ledger_collector_day on public.ledger_entries (org_id, collector_id, value_date);
create index audit_org_at on public.audit_log (org_id, at desc);
create index audit_row on public.audit_log (table_name, row_id);

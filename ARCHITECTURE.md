# Architecture

Status key: **[built]** exists and is tested · **[contract]** the server side and rules exist and the
flow is proven in tests, but the production client loop is not written · **[planned]** designed, not built.

## 1. System overview

```
┌──────────────────────────── Android phone (Capacitor 8 WebView, https://localhost) ─────────────────────────────┐
│                                                                                                                │
│  React 19 UI ── TanStack Router (hash) ── TanStack Query (cache cleared on lock)                               │
│       │                                                                                                        │
│  Session (state machine) ── Vault ── SecureStore ──► native-biometric plugin ──► Android Keystore (TEE/StrongBox)│
│       │                         DEK (32 B) unwrapped only after PIN/biometric                                   │
│       ▼                                                                                                        │
│  SqlDriver (single FIFO queue) ──► fast-sql plugin ──► token-auth HTTP bridge 127.0.0.1 ──► SQLCipher file      │
│       │                                                                    <filesDir>/vsm_ledger.db (AES-256)  │
│  LedgerRepository ── loan engine (@vsm/shared) ── AI engine (@vsm/ai-engine)                                   │
│       │ append = entry + outbox row + audit row, one transaction                                               │
└───────┼────────────────────────────────────────────────────────────────────────────────────────────────────────┘
        │ HTTPS only (network_security_config: cleartext solely to 127.0.0.1)                                     
        ▼                                                                                                        
┌──────────────── Supabase ────────────────┐
│ PostgREST/RPC ── RLS (org_id + branch)   │
│ ledger trigger: authorise → lock loan →  │
│   chain check (VSM01) → hash (VSM02) →   │
│   server_seq (per-org commit order)      │
│ audit_log (append-only)                  │
└──────────────────────────────────────────┘
```

## 2a. Offline-first: SQLCipher → outbox → Postgres RLS delta sync

```
 COLLECT (offline OK)                         PUSH  [contract]                         PULL  [contract]
 ───────────────────                          ─────────────────                        ─────────────────
 recordPayment()                              for row in outbox WHERE PENDING          SELECT … WHERE server_seq > watermark
   BEGIN IMMEDIATE (queue-serialised)         ORDER BY seq:                            ORDER BY server_seq (RLS-filtered)
   head = last entry of loan                    INSERT ledger_entries (as user, RLS)   apply rows locally (server_seq set
   entry.prev_hash = head.entry_hash              ├─ ok ───────► mark DONE,             ⇒ frozen), advance sync_state
   entry.hash = SHA256(v1 canonical)              │              store server_seq        .watermark
   INSERT ledger_entries                          ├─ VSM01 ─┐
   INSERT sync_outbox (client_mutation_id)        │         ▼
   INSERT local_audit                             │   mutation id already on server?
   COMMIT                                         │     yes → lost ack → mark DONE
                                                  │     no  → rebaseUnsynced(detail.expected_index,
                                                  │           detail.expected_prev_hash) → retry
                                                  ├─ 23505 on client_mutation_id → already applied → DONE
                                                  └─ 42501 / VSM02 / VSM05 → FAILED, surface to user
```

Properties, each proven in `tests/unit/syncOutbox.test.ts`:

- **Atomic enqueue.** An entry and its outbox row commit together or not at all.
- **Persistence.** The outbox survives an app restart, in the original order.
- **Byte-identical hashing.** The server recomputes each device-made hash and accepts it.
- **Idempotency.** A lost acknowledgement comes back as VSM01, because the chain trigger runs before the unique index. The loop therefore checks `client_mutation_id` *before* rebasing. The `(org_id, client_mutation_id)` unique key is the backstop.
- **Convergence.** When two phones fork a chain offline, the second phone rebases. Its entries keep their id, amount, receipt and mutation id; only the index and hashes move.
- **Watermark pull** returns only rows committed after the watermark (`server_seq` is commit-ordered per org).

## 2b. 3-tap collection flow and passbook state machine

```
 [planned UI, built domain]
 Tap 1: Today's route (risk-ranked list) ──► Tap 2: borrower card (amount prefilled = nextDue.remaining)
        ──► Tap 3: Collect (CASH/UPI)  ──► receipt + optional WhatsApp nudge

 Ledger entry lifecycle (device)
   ┌──────────┐  push ok   ┌──────────┐
   │ UNSYNCED │──────────► │  SYNCED  │  (server_seq set ⇒ every column frozen by trigger)
   │ (outbox  │            └──────────┘
   │ PENDING) │◄─┐ VSM01: rebase (index/hash move, content fixed)
   └──────────┘  │
        └────────┘
   any entry ──REVERSAL (one per parent, never of a reversal)──► compensated (row stays, `reversed` flag in passbook)

 Loan position (packages/shared/src/loanEngine.ts) [built]
   CURRENT ──(oldest unpaid due date passed)──► GRACE (dpd ≤ graceDays) ──► OVERDUE (dpd > graceDays)
      ▲                                                                       │
      └──────────────── payments clear arrears (waterfall) ◄──────────────────┘
   any ──(outstanding = 0)──► CLOSED (overpayment kept as advance)

 Waterfall: charges (DEBIT adjustments) → installments oldest first → interest before principal.
 "Due today" is collectable, not late (dpd 0).
```

## 2c. AI pipeline

```
 ledger entries ─► loanPosition() ─► featuresFrom() ─► scoreRisk() ─► rankByRisk()   [built, deterministic]
                                                         │ reasons[] (explainable points)
                                                         ▼
                                     band ─► toneFor() ─► generateNudge(en|ta|tanglish)  [built, templates]
                                                         │ safeName/safeLoanNo/redactPii on every field
                                                         ▼
                                                  whatsappLink()  (wa.me, URL-encoded)

 Owner question ─► redactPii() ─► LLM (server-side) ─► SQL text   [planned: model call + endpoint]
                                                         │ untrusted
                                                         ▼
                        guardCopilotSql(): lexer allowlist     [built]
                          one SELECT/WITH · no comments/params/prefixed strings
                          tables ∈ {loans, borrowers, ledger_entries, branches}
                          functions allowlisted · no org_id · no PII columns
                                                         ▼
                        scopeCopilotSql(): WITH loans AS (SELECT * FROM main.loans
                          WHERE org_id = ?1) … copilot_q AS (<query>) LIMIT 500   [built]
                                                         ▼
                        read-only connection (device) / RLS as user (server)
```

The risk score uses integer points only. Each factor has a cap, and the caps sum to 100:

| Factor | Max points |
|---|---|
| DPD | 42 |
| Overdue amount | 20 |
| Missed collections | 15 |
| Recency of last payment | 15 |
| Reversals | 8 |

Bands: LOW below 20, MEDIUM 20–44, HIGH 45–69, CRITICAL 70 and above. Closed loans always rank last.

## 3. State management

- **`Session`** (`apps/mobile/src/app/session.ts`) is the root state machine:

  ```
  booting → fatal | signIn{wiped} → createOrg → setupPin → locked{status} ⇄ unlocked{db,status}
  ```

  - Only `unlocked` mounts the router and the QueryClient.
  - Locking closes the database, drops the key and clears every cached query.
  - `useSyncExternalStore` exposes the phase to React.
- **Server state** lives in TanStack Query. Keys are scoped per screen (for example `['outbox','pending']`), and the cache is never persisted to disk.
- **Preferences** (language, theme) live in Capacitor Preferences. Secrets never do.

## 4. i18n

- `en.json` and `ta.json` hold matching keys. `ta satisfies Record<MessageKey,string>` makes a missing translation a compile error.
- `I18nProvider` stores the choice under `ui.lang` and sets `<html lang>`. CSS gives Tamil text a taller line-height.
- Fonts are self-hosted (Instrument Sans, Bricolage Grotesque, Noto Sans Tamil), because the CSP forbids remote font loads.
- Borrower-facing reminders come from `packages/ai-engine/src/nudgeGenerator.ts` (en / ta / tanglish), separate from UI strings.

## 5. Capacitor native bridge

| Plugin | Use | Notes |
|---|---|---|
| `@capgo/capacitor-fast-sql` 8.3 | SQLCipher DB | HTTP bridge on 127.0.0.1 with a per-session token. Android `execSQL` runs single statements. SQLCipher is `compileOnly` in the plugin, so the app must add `net.zetetic:sqlcipher-android:4.20.0` (Step 6). |
| `@capgo/capacitor-native-biometric` 8.9 | Key slots | `setData` with `AccessControl.NONE` gives Keystore AES-GCM without a prompt (PIN slot wrapper). `BIOMETRY_CURRENT_SET` gives a CryptoObject that is invalidated on new enrolment. |
| `@capacitor/app` | Auto-lock | `appStateChange`, with `BACKGROUND_LOCK_MS = 120000` |
| `@capacitor/preferences` | Non-secret settings | |
| `@capacitor/filesystem` | Wipe | Deletes the `.db`, `-wal`, `-shm` and `-journal` files |
| `@capacitor/device`, `@capacitor/haptics` | Device label, PIN feedback | |
| Custom `SecureScreen` plugin | FLAG_SECURE toggle | **[planned, Step 6]** |

## 6. Repository layout

See HANDOFF.md → "Repository tree & key file map".

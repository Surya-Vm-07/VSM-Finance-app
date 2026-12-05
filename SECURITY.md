# Security

Scope: the Android app, the device database, the Supabase backend, and the AI features.
Status key:

- **✅ verified**: an automated test proves it.
- **🟡 implemented, needs device**: the code is written, but the claim can only be confirmed on real Android hardware.
- **❌ not yet built**: a planned control.

## 1. Assets

| Asset | Where it lives |
|---|---|
| Borrower identity (name, phone, address, occupation) | Device DB and Postgres |
| Money movements (ledger) and outstanding balances | Device DB and Postgres |
| Data-encryption key (DEK) | Keystore-wrapped slots on the device |
| Session tokens | Supabase session, stored in the Keystore-backed SecureStore |
| Tenant boundary between finance companies | Postgres RLS |

## 2. Threat model

| # | Threat | Attack | Controls | Status |
|---|---|---|---|---|
| T1 | **Lost or stolen agent phone** | Read the DB file or the app UI | SQLCipher AES-256 with a random 256-bit DEK. The DEK exists only wrapped: in a Keystore biometric slot, and in a PIN slot (PBKDF2-SHA256 600k → AES-GCM, then wrapped again by Keystore). Auto-lock on cold start and after 2 min in the background. Locking closes the DB and clears the query cache. | Lockout and slot logic ✅ (`tests/security/rlsAndAuth.test.ts`, `apps/mobile/test/vault.test.ts`). Hardware path 🟡 |
| T2 | **PIN brute force** | Guess the 6-digit PIN | 5 failures → 30 s; 10 → 5 min; the 15th wipes both slots, the DB and the identity. Each attempt is counted *before* verification. A deleted counter resumes at 10. Clock rollback re-imposes the full delay. Weak PINs (sequences, repeats) are refused at setup. | ✅ |
| T3 | **Rooted device** | Root reads app files, hooks the WebView, or edits the DB | Root can read memory while the app is unlocked; **no app can fully defend against that**. Mitigations: the DEK is never written in the clear; StrongBox is used when present; the hash chain makes an offline edit to the ledger detectable on the device (verify) and rejected by the server (VSM02/VSM01); every hash is recomputed server-side. Root detection or Play Integrity attestation is not built. | Tamper detection ✅ (`tests/unit/ledgerHashChain.test.ts`). Attestation ❌ |
| T4 | **MITM** | Intercept Supabase traffic on hostile Wi-Fi | HTTPS only; a CSP `connect-src` allowlist; `network_security_config` refusing cleartext except 127.0.0.1 (the fast-sql bridge, which is token-authenticated) and refusing user-installed CAs in release. Certificate pinning: decision pending (see HANDOFF review questions). | CSP ✅. Android config ❌ (Step 6) |
| T5 | **Cross-tenant data leak** | Company B reads or writes company A's data, or infers it from errors | RLS on every table by `org_id` and branch. Ledger trigger *authorises first* and returns a flat 42501 with no chain hint. Helpers are SECURITY DEFINER with `search_path=''`. Copilot SQL is tenant-scoped by wrapping and cannot name `org_id`. | ✅ (`supabase/tests/db.test.ts`, `tests/security/rlsAndAuth.test.ts`, `tests/unit/aiEngine.test.ts`) |
| T6 | **Collector fraud** | An agent pockets cash and later edits, deletes or "reverses" the entry; posts waivers; collects under another name | Append-only ledger (no UPDATE/DELETE for any role, owner included). Agents may reverse only their own entries from the same day. Agents cannot post ADJUSTMENTs. The collector must equal `auth.uid()` and the device must be registered and not revoked. Every entry carries its receipt, device and timestamp; the audit log is append-only. Reversal count is a risk signal. | ✅ |
| T7 | **Screen capture / shoulder surfing** | Screenshots, screen recording, recent-apps thumbnail | `FLAG_SECURE` on by default, toggled by a native plugin. | ❌ (Step 6) |
| T8 | **Backup extraction** | `adb backup` or cloud backup of app data | `allowBackup="false"`, plus `dataExtractionRules` excluding everything. | ❌ (Step 6) |
| T9 | **XSS / script injection in the WebView** | A malicious borrower name or a spreadsheet cell | React escaping; no `dangerouslySetInnerHTML`. CSP has `script-src 'self' 'wasm-unsafe-eval'` with no inline script and no eval. Input is cleaned (control and bidi characters stripped, NFC). `neutraliseFormula` on Excel export. | ✅ (CSP checked in the e2e run, no violations) |
| T10 | **Prompt / SQL injection through the copilot** | A model emits `DROP`, `UNION … sqlite_master`, another org's id, PII columns | Lexer allowlist rejects comments, multiple statements, params, prefixed strings, recursion, unknown functions and tables, schemas, `org_id`, and PII columns. Then each table is wrapped in a CTE scoped to the org, and output is capped at 500 rows. | ✅ 38 cases |
| T11 | **PII leaking into messages or LLM prompts** | A name field contains a phone number, Aadhaar, link or markup | `safeName` / `redactPii` strip phones, 12-digit IDs, PAN, e-mail, URLs and WhatsApp markup before templating or model calls. | ✅ |
| T12 | **Replay / duplicate sync** | Re-sent mutations double-count money or re-create rows | `sync_push` looks up `(org_id, client_mutation_id)` before inserting and answers `DUPLICATE`; a reused key on another id is refused. `sync_upsert` does the same for borrowers and loans through `app.find_mutation` (DEFINER, membership first, the caller's own mutations only), updates only mutable columns, and refuses a stale `row_version` (CONFLICT); loan terms cannot change after creation. Unique index and per-loan chain index are the backstops. | ✅ (`syncManager.test.ts` mutation-tested, `serverUpsert.test.ts`, `loanSync.test.ts`) |
| T13 | **Malicious or compromised server / MITM on pull** | Inject or alter ledger rows the phone then trusts | The device re-hashes every pulled entry, checks its link to the previous entry, and re-verifies the loan's whole chain before the page commits; rows for another org or a backwards watermark are refused. Any failure rolls back the page (INTEGRITY) and keeps the local ledger. **Limit:** hashes are unkeyed SHA-256, so a server or MITM that forges a *self-consistent* chain for entries this phone never held is not detected; entries the phone already holds cannot be altered (hash mismatch on a synced row → INTEGRITY). Detecting forgery needs per-device entry signatures (Keystore key). Loan/borrower field values are not integrity-protected. | ✅ corruption and altered held entries, ❌ forged foreign chain |

## 3. Verification checklist

| Control | How to verify | Status |
|---|---|---|
| SQLCipher active | The app refuses to open if `PRAGMA cipher_version` is empty (`fastSqlBackend.ts`). On device: `adb pull` the DB, then `sqlite3 vsm_ledger.db .tables` must fail with "file is not a database". | 🟡 |
| SQLCipher AES-256 + random DEK | DEK = 32 random bytes, passed as a hex key. `vault.test.ts`: "never stores the DEK or PIN in the clear". | ✅ logic, 🟡 device |
| Keystore TEE / StrongBox wrapping | `SecureStore.hardwareBacked` is shown on the Security screen. On device: check the KeyInfo `isInsideSecureHardware` log. | 🟡 |
| Biometric invalidated on new enrolment | `BIOMETRY_CURRENT_SET`; vault test "disables a biometric slot invalidated by a new enrolment". On device: enroll a new finger, and the slot must be refused and removed. | ✅ logic, 🟡 device |
| PIN lockout 5/10/15 | `tests/security/rlsAndAuth.test.ts` → PIN lockout escalation | ✅ |
| Auto-lock 2 min | `autoLock.ts`. On device: background the app for 2 min 5 s, and the PIN must be required. | 🟡 |
| `FLAG_SECURE` | The screenshot must come out black; recent-apps must be blank. | ❌ |
| `allowBackup="false"` | `adb backup -f x.ab app.vsmfinance.loandesk` must give an empty archive. | ❌ |
| network_security_config | mitmproxy with a user CA must give TLS failure in release builds. | ❌ |
| CSP | e2e run with the production build: zero CSP console violations. | ✅ (Step 2 run) |
| Hash chain verify | `tests/unit/ledgerHashChain.test.ts` (1-paisa edit → break at that index; re-hash → break at the next link; delete → gap); Security screen → Verify | ✅ |
| Server re-derives hashes | `supabase/tests/db.test.ts`, plus VSM02 in `rlsAndAuth.test.ts`. The device-built entries in `syncOutbox.test.ts` are accepted. | ✅ |
| Device re-derives pulled hashes | `syncManager.test.ts` → "rejects a tampered pulled entry and commits nothing from that page" | ✅ |
| Sync RPCs grant nothing new | `sync_push` / `sync_pull` are SECURITY INVOKER, executable by `authenticated` only; `syncManager.test.ts` → RLS-limited pull, foreign-org pull 42501, revoked device FAILED | ✅ |
| Append-only, all roles | Device VSM03; server VSM03 even as the database admin | ✅ |
| Tenant isolation | `rlsAndAuth.test.ts`, `db.test.ts` (including the cross-tenant probe with no hash in the error detail) | ✅ |
| R8 / minify, debuggable=false, WebView debugging off | `webContentsDebuggingEnabled: false` is set. Gradle settings: Step 6. | 🟡 / ❌ |

## 4. Reporting

Report suspected vulnerabilities privately to the repository owner. Do not open a public issue.

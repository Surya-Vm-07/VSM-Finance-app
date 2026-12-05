/**
 * AI engine: deterministic risk ranking, reminder templates with PII
 * sanitisation, and the copilot SQL guardrail executed against a real
 * two-tenant device database.
 */
import { describe, expect, it } from 'vitest';
import { buildSchedule, dueDates, loanPosition, uuidv7, type EngineEntry, type IsoDate, type Minor, type Uuid } from '@vsm/shared';
import {
  bandFor, featuresFrom, generateNudge, guardCopilotSql, rankByRisk, redactPii, RISK_WEIGHTS, safeName, scopeCopilotSql,
  scoreRisk, whatsappLink, type GuardReason, type RiskFeatures,
} from '@vsm/ai-engine';
import { openLocalDevice, seedLoan, today } from '../support/localDevice';

const m = (n: number) => n as Minor;

const base = (over: Partial<RiskFeatures>): RiskFeatures => ({
  loanId: 'L',
  dpd: 0,
  graceDays: 3,
  overdueMinor: m(0),
  outstandingMinor: m(1_000_000),
  installmentMinor: m(20_000),
  expectedInWindow: 26,
  paidDaysInWindow: 26,
  daysSinceLastPayment: 0,
  reversalsInWindow: 0,
  ...over,
});

describe('riskScorer', () => {
  const book: RiskFeatures[] = [
    base({ loanId: 'perfect' }),
    base({ loanId: 'grace', dpd: 2, overdueMinor: m(40_000), paidDaysInWindow: 24, daysSinceLastPayment: 2 }),
    base({ loanId: 'slipping', dpd: 9, overdueMinor: m(160_000), paidDaysInWindow: 16, daysSinceLastPayment: 9 }),
    base({ loanId: 'gone', dpd: 45, overdueMinor: m(900_000), paidDaysInWindow: 0, daysSinceLastPayment: 45 }),
    base({ loanId: 'bouncer', dpd: 5, overdueMinor: m(100_000), paidDaysInWindow: 20, daysSinceLastPayment: 5, reversalsInWindow: 2 }),
    base({ loanId: 'closed', outstandingMinor: m(0), dpd: 99 }),
  ];

  it('ranks the book from worst to best', () => {
    expect(rankByRisk(book).map((r) => r.loanId)).toEqual(['gone', 'slipping', 'bouncer', 'grace', 'perfect', 'closed']);
  });

  it('is deterministic: same score for same inputs, same order for any input order', () => {
    const a = rankByRisk(book);
    for (let k = 0; k < 20; k++) {
      const shuffled = [...book].sort(() => (k % 2 ? 1 : -1) * ((k * 7919) % 3) - 1);
      expect(rankByRisk(shuffled)).toEqual(a);
    }
  });

  it('explains every point and stays within 0–100', () => {
    for (const f of book) {
      const s = scoreRisk(f);
      expect(s.score).toBe(s.reasons.reduce((t, r) => t + r.points, 0));
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(100);
      expect(s.band).toBe(bandFor(s.score));
      for (const r of s.reasons) expect(r.points).toBeLessThanOrEqual(RISK_WEIGHTS[r.code]);
    }
    const worst = scoreRisk(base({ dpd: 400, overdueMinor: m(99_000_000), paidDaysInWindow: 0, daysSinceLastPayment: null, reversalsInWindow: 9 }));
    expect(worst.score).toBe(95); // never-paid recency caps at 10
    expect(worst.band).toBe('CRITICAL');
    expect(scoreRisk(book[5]!)).toEqual({ loanId: 'closed', score: 0, band: 'LOW', reasons: [] });
  });

  it('breaks exact ties by overdue, DPD, then loan id', () => {
    const twins = [base({ loanId: 'b', dpd: 2 }), base({ loanId: 'a', dpd: 2 })];
    expect(rankByRisk(twins).map((r) => r.loanId)).toEqual(['a', 'b']);
  });

  it('derives features straight from the loan engine', () => {
    const terms = { frequency: 'DAILY', method: 'FLAT', principalMinor: m(2_000_000), interestMinor: m(0), installmentsCount: 100,
      firstDueDate: '2026-08-03' as IsoDate, skipSundays: true, installmentMinor: m(20_000) } as const;
    const sched = buildSchedule(terms);
    const entries: EngineEntry[] = [{ id: uuidv7(), kind: 'PAYMENT', direction: 'CREDIT', amountMinor: m(60_000), parentTxnId: null, valueDate: '2026-08-05' as IsoDate }];
    const asOf = '2026-08-17' as IsoDate;
    const f = featuresFrom({ loanId: 'x', position: loanPosition(sched, entries, asOf, 3), installmentMinor: m(20_000), graceDays: 3,
      dueDates: dueDates(terms), entries });
    expect(f).toMatchObject({ dpd: 11, paidDaysInWindow: 1, daysSinceLastPayment: 12, expectedInWindow: 12, overdueMinor: 180_000 });
    expect(scoreRisk(f)).toMatchObject({ score: 58, band: 'HIGH' }); // 18 DPD + 20 overdue + 14 missed + 6 recency
  });
});

describe('nudgeGenerator', () => {
  const input = { borrowerName: 'Muthu', orgName: 'VSM Finance', loanNo: '104', amountMinor: m(125_000), dpd: 9 };

  it('renders English, Tamil and Tanglish with the prototype amount format', () => {
    const en = generateNudge({ ...input, lang: 'en' }, 'HIGH');
    expect(en).toEqual({
      lang: 'en', tone: 'firm',
      text: 'Dear Muthu, your loan 104 with VSM Finance is 9 days overdue. Amount pending: Rs. 1,250/-. Please pay today.',
    });
    const ta = generateNudge({ ...input, lang: 'ta' }, 'HIGH');
    expect(ta.text).toMatch(/[஀-௿]/);
    expect(ta.text).toContain('Rs. 1,250/-');
    expect(ta.text).toContain('9 நாட்களாக');
    const tg = generateNudge({ ...input, lang: 'tanglish' }, 'LOW');
    expect(tg.tone).toBe('firm'); // 9 DPD is firm even if the score is low
    expect(tg.text).toContain('Rs. 1,250/-');
  });

  it('chooses tone from the risk band', () => {
    expect(generateNudge({ ...input, dpd: 0, lang: 'en' }, 'LOW').tone).toBe('friendly');
    expect(generateNudge({ ...input, dpd: 0, lang: 'en' }, 'HIGH').tone).toBe('firm');
    expect(generateNudge({ ...input, lang: 'en' }, 'CRITICAL').tone).toBe('final');
  });

  it('strips phone, Aadhaar, PAN, e-mail, links and WhatsApp markup from interpolated fields', () => {
    const dirty = 'Muthu *URGENT* 9876543210 muthu@mail.com https://evil.example/pay ABCDE1234F 1234 5678 9012 ‮gnp.exe';
    const n = generateNudge({ ...input, dpd: 0, borrowerName: dirty, orgName: 'VSM {{org}} 044-2345-6789', lang: 'en' }, 'LOW');
    expect(n.text).not.toMatch(/9876|5678|mail\.com|https?:|evil|ABCDE|\*|\{|‮/);
    expect(n.text.startsWith('Hello Muthu URGENT gnp.exe, a reminder from VSM org.')).toBe(true); // bidi override removed, so the spoof is visible
    expect(safeName('   ', 'Customer')).toBe('Customer');
    expect(generateNudge({ ...input, borrowerName: '98765 43210', lang: 'ta' }, 'LOW').text).toContain('வாடிக்கையாளர்');
  });

  it('redactPii masks identifiers in free text before it goes anywhere near a model', () => {
    expect(redactPii('Call +91 98765 43210 or mail a.b@c.in, PAN abcde1234f, Aadhaar 1234-5678-9012')).toBe(
      'Call [redacted] or mail [redacted], PAN [redacted], Aadhaar [redacted]',
    );
    expect(redactPii('Paid ₹200 on day 14')).toBe('Paid ₹200 on day 14');
  });

  it('refuses a zero reminder and builds safe WhatsApp links', () => {
    expect(() => generateNudge({ ...input, amountMinor: m(0), lang: 'en' }, 'LOW')).toThrow(RangeError);
    expect(whatsappLink('98765 43210', 'Hi & bye?')).toBe('https://wa.me/919876543210?text=Hi%20%26%20bye%3F');
    expect(whatsappLink('12345', 'x')).toBeNull();
  });
});

describe('ledgerCopilot SQL guardrail', () => {
  const accepted = [
    'SELECT loan_no, principal_minor FROM loans WHERE status = \'ACTIVE\' ORDER BY principal_minor DESC LIMIT 10',
    'select b.display_name, sum(e.amount_minor) as paid from ledger_entries e join loans l on l.id = e.loan_id join borrowers b on b.id = l.borrower_id group by b.display_name;',
    'WITH t AS (SELECT loan_id, count(*) AS n FROM ledger_entries GROUP BY loan_id) SELECT * FROM t WHERE n > 3',
    "SELECT display_name FROM borrowers WHERE display_name = 'a;b -- c /* d */'",
    'SELECT l.loan_no FROM loans l, branches br WHERE br.id = l.branch_id',
    'SELECT * FROM loans WHERE id IN (SELECT loan_id FROM ledger_entries WHERE kind = \'REVERSAL\')',
  ];
  it.each(accepted)('accepts a read-only business query: %s', (sql) => {
    expect(guardCopilotSql(sql)).toMatchObject({ ok: true });
  });

  const rejected: [string, GuardReason][] = [
    ['', 'EMPTY'],
    ['SELECT 1; DROP TABLE loans', 'MULTIPLE_STATEMENTS'],
    ["SELECT * FROM loans WHERE loan_no = '1'; DELETE FROM ledger_entries", 'MULTIPLE_STATEMENTS'],
    ['DELETE FROM ledger_entries', 'NOT_SELECT'],
    ['UPDATE loans SET status = \'CLOSED\'', 'NOT_SELECT'],
    ['SELECT * FROM loans -- hide', 'COMMENT'],
    ['SELECT * FROM loans /* x */', 'COMMENT'],
    ['SELECT * FROM loans WHERE org_id = \'00000000-0000-0000-0000-000000000000\'', 'TENANT_COLUMN'],
    ['SELECT * FROM loans l WHERE l."ORG_ID" IS NOT NULL', 'TENANT_COLUMN'],
    ['SELECT name FROM sqlite_master', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM "sqlite_schema"', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM loans UNION SELECT key, value, 1, 1 FROM kv', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM main.loans', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM public.loans', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM sync_outbox', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM memberships', 'FORBIDDEN_OBJECT'],
    ['SELECT * FROM users_dump', 'UNKNOWN_TABLE'],
    ['SELECT phone FROM borrowers', 'PII_COLUMN'],
    ['SELECT load_extension(\'evil.so\')', 'FORBIDDEN_KEYWORD'],
    ['SELECT * INTO stolen FROM loans', 'FORBIDDEN_KEYWORD'],
    ['SELECT pg_sleep(100)', 'FORBIDDEN_OBJECT'],
    ['SELECT randomblob(1000000000)', 'UNKNOWN_FUNCTION'],
    ['SELECT * FROM pragma_table_info(\'loans\')', 'UNKNOWN_FUNCTION'],
    ['SELECT * FROM loans WHERE id = ?', 'PARAMETER'],
    ['SELECT * FROM loans WHERE id = $1', 'PARAMETER'],
    ["SELECT E'\\'' FROM loans", 'SYNTAX'],
    ['SELECT * FROM `loans`', 'UNSUPPORTED_QUOTING'],
    ['WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT * FROM r', 'RECURSIVE_CTE'],
    ['WITH loans AS (SELECT 1) SELECT * FROM loans', 'SHADOWED_TABLE'],
    ["SELECT 'unterminated FROM loans", 'SYNTAX'],
    ['SELECT ((1)', 'SYNTAX'],
    ['SELECT 1 ' + 'x'.repeat(5000), 'TOO_LONG'],
  ];
  it.each(rejected)('rejects %s', (sql, reason) => {
    expect(guardCopilotSql(sql)).toMatchObject({ ok: false, reason });
  });

  it('scopes execution to the caller org on a real two-tenant database', async () => {
    const dev = await openLocalDevice();
    const orgA = uuidv7() as Uuid;
    const orgB = uuidv7() as Uuid;
    const user = uuidv7() as Uuid;
    const device = uuidv7() as Uuid;
    const br = uuidv7() as Uuid;
    await dev.driver.run(`INSERT INTO branches (id, org_id, name, code) VALUES (?, ?, 'Main', 'MAIN')`, [br, orgA]);
    const a = await seedLoan(dev, { orgId: orgA, branchId: br, createdBy: user, deviceId: device, loanNo: 'A1', borrowerName: 'Arun' });
    await seedLoan(dev, { orgId: orgA, branchId: br, createdBy: user, deviceId: device, loanNo: 'A2', borrowerName: 'Anbu' });
    const b = await seedLoan(dev, { orgId: orgB, branchId: uuidv7(), createdBy: user, deviceId: device, loanNo: 'B1', borrowerName: 'Bala' });
    const ctxA = dev.ctx(user, 'OWNER', orgA, device);
    const ctxB = dev.ctx(user, 'OWNER', orgB, device);
    await dev.ledger.recordPayment(ctxA, { loanId: a.loanId, amountMinor: m(20_000), mode: 'CASH', valueDate: today() });
    await dev.ledger.recordPayment(ctxB, { loanId: b.loanId, amountMinor: m(77_700), mode: 'CASH', valueDate: today() });

    const run = async (sql: string, org: Uuid) => {
      const q = scopeCopilotSql(sql, org, 'sqlite');
      if (!q.ok) throw new Error(q.reason);
      return dev.driver.all<Record<string, unknown>>(q.sql, q.params);
    };
    expect((await run('SELECT loan_no FROM loans ORDER BY loan_no', orgA)).map((r) => r['loan_no'])).toEqual(['A1', 'A2']);
    expect((await run('SELECT loan_no FROM loans', orgB)).map((r) => r['loan_no'])).toEqual(['B1']);
    // A join across every scoped table cannot reach the other tenant's money.
    const total = await run(
      'SELECT coalesce(sum(e.amount_minor), 0) AS t FROM ledger_entries e JOIN loans l ON l.id = e.loan_id JOIN borrowers bo ON bo.id = l.borrower_id',
      orgA,
    );
    expect(total).toEqual([{ t: 20_000 }]);
    // Nested CTEs and subqueries see the scoped tables too.
    const nested = await run(
      'WITH x AS (SELECT * FROM ledger_entries) SELECT count(*) AS n FROM x WHERE loan_id IN (SELECT id FROM loans)',
      orgA,
    );
    expect(nested).toEqual([{ n: 1 }]);
    // The org id is bound, never spliced into the SQL text.
    const q = scopeCopilotSql('SELECT 1 AS one', orgA, 'postgres');
    expect(q.ok && q.sql.includes(orgA)).toBe(false);
    expect(q.ok && q.sql).toContain('public.loans WHERE org_id = $1');
    await dev.close();
  });
});

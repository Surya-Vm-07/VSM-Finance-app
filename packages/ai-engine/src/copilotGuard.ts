/**
 * Guardrail for the ledger copilot's text-to-SQL output.
 *
 * Model output is untrusted input. Before anything runs it must pass a lexer
 * based allowlist check (one read-only SELECT over four business tables,
 * allowlisted functions only, no comments, no parameters, no tenancy column),
 * and then it is wrapped so that each table name resolves to a CTE already
 * filtered to the caller's org. The model can never name another tenant,
 * because it cannot reference `org_id` or reach the real tables at all.
 *
 * Defence in depth, not the only wall: the query also runs on a read-only
 * connection (device) or under RLS as the signed-in user (server).
 */

export const COPILOT_TABLES = ['loans', 'borrowers', 'ledger_entries', 'branches'] as const;
export const COPILOT_MAX_SQL = 4000;
export const COPILOT_MAX_ROWS = 500;

export type GuardReason =
  | 'EMPTY'
  | 'TOO_LONG'
  | 'SYNTAX'
  | 'COMMENT'
  | 'MULTIPLE_STATEMENTS'
  | 'NOT_SELECT'
  | 'FORBIDDEN_KEYWORD'
  | 'FORBIDDEN_OBJECT'
  | 'TENANT_COLUMN'
  | 'PII_COLUMN'
  | 'UNKNOWN_TABLE'
  | 'SHADOWED_TABLE'
  | 'UNKNOWN_FUNCTION'
  | 'PARAMETER'
  | 'UNSUPPORTED_QUOTING'
  | 'RECURSIVE_CTE';

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: GuardReason; detail: string };

type TokKind = 'word' | 'qident' | 'string' | 'number' | 'punct';
interface Tok {
  kind: TokKind;
  /** Lower-cased for words and quoted identifiers. */
  value: string;
  start: number;
  end: number;
}

const FORBIDDEN_KEYWORDS = new Set([
  'insert', 'update', 'delete', 'replace', 'merge', 'upsert', 'drop', 'alter', 'create', 'attach', 'detach',
  'pragma', 'vacuum', 'reindex', 'analyze', 'grant', 'revoke', 'truncate', 'copy', 'execute', 'exec', 'call',
  'do', 'into', 'returning', 'begin', 'commit', 'rollback', 'savepoint', 'release', 'lock', 'notify', 'listen',
  'set', 'reset', 'show', 'explain', 'load_extension',
]);

/** Schemas, system catalogues and every app table outside the copilot's four. */
const FORBIDDEN_OBJECTS = new Set([
  'main', 'temp', 'public', 'app', 'auth', 'storage', 'extensions', 'information_schema',
  'kv', 'sync_outbox', 'sync_state', 'local_audit', 'schema_migrations', 'audit_log', 'sync_mutations',
  'devices', 'memberships', 'orgs', 'org_sync_counters', 'users',
]);
const FORBIDDEN_PREFIX = /^(?:sqlite_|pg_)/;

const PII_COLUMNS = new Set(['phone', 'address', 'geo_lat', 'geo_lng', 'geo_accuracy_m']);

const FUNCTIONS = new Set([
  'count', 'sum', 'avg', 'min', 'max', 'total', 'coalesce', 'ifnull', 'nullif', 'round', 'abs',
  'date', 'datetime', 'strftime', 'julianday', 'substr', 'substring', 'lower', 'upper', 'length', 'trim',
  'cast', 'date_trunc', 'extract', 'to_char', 'group_concat', 'string_agg',
]);

/** Keywords that may legitimately precede '(' (subqueries, lists, windows). */
const STRUCTURAL = new Set([
  'in', 'exists', 'as', 'from', 'join', 'where', 'and', 'or', 'not', 'on', 'using', 'over', 'filter',
  'when', 'then', 'else', 'select', 'between', 'is', 'like', 'distinct', 'all', 'any', 'by', 'having',
  'limit', 'offset', 'union', 'except', 'intersect',
]);

/** Words that end a FROM item, so they are never taken as an alias. */
const CLAUSE_WORDS = new Set([
  'where', 'group', 'order', 'having', 'limit', 'offset', 'union', 'except', 'intersect', 'join', 'inner',
  'left', 'right', 'full', 'outer', 'cross', 'natural', 'on', 'using', 'window', 'select', 'from',
]);

class Reject extends Error {
  constructor(readonly reason: GuardReason, readonly detail: string) {
    super(detail);
  }
}

function lex(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if ((c === '-' && sql[i + 1] === '-') || (c === '/' && sql[i + 1] === '*') || c === '#') {
      throw new Reject('COMMENT', 'Comments are not allowed');
    }
    if (c === "'") {
      let j = i + 1;
      let val = '';
      for (;;) {
        if (j >= n) throw new Reject('SYNTAX', 'Unterminated string');
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { val += "'"; j += 2; continue; }
          break;
        }
        val += sql[j];
        j++;
      }
      const prev = out[out.length - 1];
      // E'..', U&'..', X'..' change how the literal is read and could desync
      // this lexer from the database's; plain literals only.
      if (prev && prev.end === i && (prev.kind === 'word' || prev.value === '&')) {
        throw new Reject('SYNTAX', 'Prefixed string literals are not allowed');
      }
      out.push({ kind: 'string', value: val, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const j = sql.indexOf('"', i + 1);
      if (j < 0) throw new Reject('SYNTAX', 'Unterminated identifier');
      const name = sql.slice(i + 1, j);
      if (name.includes('"') || name === '') throw new Reject('SYNTAX', 'Bad quoted identifier');
      out.push({ kind: 'qident', value: name.toLowerCase(), start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === '`' || c === '[') throw new Reject('UNSUPPORTED_QUOTING', 'Use plain identifiers');
    if (c === '?' || c === '$' || c === ':' && /[A-Za-z_]/.test(sql[i + 1] ?? '') || c === '@') {
      throw new Reject('PARAMETER', 'Placeholders and variables are not allowed');
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j]!)) j++;
      out.push({ kind: 'word', value: sql.slice(i, j).toLowerCase(), start: i, end: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9.eE]/.test(sql[j]!)) j++;
      out.push({ kind: 'number', value: sql.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (/[(),.;:*=<>!+\-/%|&~^]/.test(c)) {
      out.push({ kind: 'punct', value: c, start: i, end: i + 1 });
      i++;
      continue;
    }
    throw new Reject('SYNTAX', `Unexpected character ${JSON.stringify(c)}`);
  }
  return out;
}

const isName = (t: Tok | undefined): t is Tok => !!t && (t.kind === 'word' || t.kind === 'qident');

function check(sql: string): string {
  const trimmed = sql.trim();
  if (trimmed === '') throw new Reject('EMPTY', 'No query');
  if (trimmed.length > COPILOT_MAX_SQL) throw new Reject('TOO_LONG', 'Query is too long');

  let toks = lex(trimmed);
  const semis = toks.filter((t) => t.kind === 'punct' && t.value === ';');
  if (semis.length > 0) {
    if (semis.length > 1 || toks[toks.length - 1] !== semis[0]) {
      throw new Reject('MULTIPLE_STATEMENTS', 'Exactly one statement is allowed');
    }
    toks = toks.slice(0, -1);
  }
  const body = toks.length > 0 ? trimmed.slice(0, toks[toks.length - 1]!.end) : '';
  const first = toks[0];
  if (!first || first.kind !== 'word' || (first.value !== 'select' && first.value !== 'with')) {
    throw new Reject('NOT_SELECT', 'Only SELECT queries are allowed');
  }

  // Names the query defines itself: `name AS (` (CTEs).
  const cteNames = new Set<string>();
  for (let i = 0; i + 2 < toks.length; i++) {
    const t = toks[i]!;
    if (isName(t) && toks[i + 1]!.value === 'as' && toks[i + 2]!.value === '(') {
      if ((COPILOT_TABLES as readonly string[]).includes(t.value)) {
        throw new Reject('SHADOWED_TABLE', `A CTE may not be named ${t.value}`);
      }
      cteNames.add(t.value);
    }
  }
  const tableOk = (name: string) => (COPILOT_TABLES as readonly string[]).includes(name) || cteNames.has(name);

  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.value === '(' && t.kind === 'punct') depth++;
    if (t.value === ')' && t.kind === 'punct') {
      depth--;
      if (depth < 0) throw new Reject('SYNTAX', 'Unbalanced parentheses');
    }
    if (!isName(t)) continue;
    const v = t.value;
    if (t.kind === 'word' && v === 'recursive') throw new Reject('RECURSIVE_CTE', 'Recursive queries are not allowed');
    if (t.kind === 'word' && FORBIDDEN_KEYWORDS.has(v)) throw new Reject('FORBIDDEN_KEYWORD', `${v.toUpperCase()} is not allowed`);
    if (FORBIDDEN_OBJECTS.has(v) || FORBIDDEN_PREFIX.test(v)) throw new Reject('FORBIDDEN_OBJECT', `${v} is not accessible`);
    if (v === 'org_id') throw new Reject('TENANT_COLUMN', 'Tenant scope is applied automatically');
    if (PII_COLUMNS.has(v)) throw new Reject('PII_COLUMN', `${v} is not available to the copilot`);

    const next = toks[i + 1];
    if (next?.kind === 'punct' && next.value === '(' && t.kind === 'word' && !FUNCTIONS.has(v) && !STRUCTURAL.has(v)) {
      throw new Reject('UNKNOWN_FUNCTION', `${v}() is not allowed`);
    }
    if (t.kind === 'word' && (v === 'from' || v === 'join')) i = checkFromList(toks, i + 1, tableOk);
  }
  if (depth !== 0) throw new Reject('SYNTAX', 'Unbalanced parentheses');
  return body;
}

/** Validate FROM/JOIN items starting at `i`; returns the index of the last token consumed. */
function checkFromList(toks: Tok[], i: number, tableOk: (n: string) => boolean): number {
  for (;;) {
    const t = toks[i];
    if (!t) throw new Reject('SYNTAX', 'FROM without a table');
    if (t.kind === 'punct' && t.value === '(') return i - 1; // subquery: the main loop walks into it
    if (!isName(t)) throw new Reject('SYNTAX', 'Expected a table name');
    if (FORBIDDEN_OBJECTS.has(t.value) || FORBIDDEN_PREFIX.test(t.value)) {
      throw new Reject('FORBIDDEN_OBJECT', `${t.value} is not accessible`);
    }
    if (toks[i + 1]?.value === '.') throw new Reject('FORBIDDEN_OBJECT', 'Schema-qualified names are not allowed');
    if (toks[i + 1]?.value === '(') throw new Reject('UNKNOWN_FUNCTION', `${t.value}() is not allowed`);
    if (!tableOk(t.value)) throw new Reject('UNKNOWN_TABLE', `Unknown table ${t.value}`);
    i++;
    // Optional alias: [AS] name
    if (toks[i]?.value === 'as' && toks[i]?.kind === 'word') i++;
    const alias = toks[i];
    if (isName(alias) && !(alias.kind === 'word' && CLAUSE_WORDS.has(alias.value))) i++;
    if (toks[i]?.kind === 'punct' && toks[i]?.value === ',') { i++; continue; }
    return i - 1;
  }
}

export function guardCopilotSql(sql: string): GuardResult {
  try {
    return { ok: true, sql: check(sql) };
  } catch (e) {
    if (e instanceof Reject) return { ok: false, reason: e.reason, detail: e.detail };
    throw e;
  }
}

export type CopilotDialect = 'sqlite' | 'postgres';

export type ScopedQuery =
  | { ok: true; sql: string; params: [string] }
  | { ok: false; reason: GuardReason; detail: string };

/**
 * Validate, then wrap: every copilot table becomes a CTE filtered to `orgId`
 * (bound as a parameter, never interpolated) and the row count is capped.
 */
export function scopeCopilotSql(sql: string, orgId: string, dialect: CopilotDialect): ScopedQuery {
  const g = guardCopilotSql(sql);
  if (!g.ok) return g;
  const schema = dialect === 'sqlite' ? 'main' : 'public';
  const p = dialect === 'sqlite' ? '?1' : '$1';
  const scoped = COPILOT_TABLES.map((t) => `${t} AS (SELECT * FROM ${schema}.${t} WHERE org_id = ${p})`).join(',\n  ');
  return {
    ok: true,
    sql: `WITH ${scoped},\n  copilot_q AS (\n${g.sql}\n)\nSELECT * FROM copilot_q LIMIT ${COPILOT_MAX_ROWS}`,
    params: [orgId],
  };
}

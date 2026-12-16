import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM build script without type declarations
import { build } from '../build.mjs';

let dir: string;
let html: string;
const scripts = () => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
const sha = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

beforeAll(() => {
  dir = build().dir;
  html = readFileSync(join(dir, 'index.html'), 'utf8');
});

describe('Loan Desk build', () => {
  it('lists the exact hash of every inline script in the CSP, and nothing else may run', () => {
    const csp = /script-src ([^;]+);/.exec(html)![1]!;
    const list = scripts();
    expect(list).toHaveLength(2);
    for (const s of list) expect(csp).toContain(sha(s));
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:/);
    expect(html).not.toMatch(/<script[^>]+src=/);
  });

  it('inlines the vendored ExcelJS 4.4.0 unchanged', () => {
    const lib = readFileSync(join(dir, '..', 'vendor', 'exceljs-4.4.0.min.js'));
    expect(createHash('sha256').update(lib).digest('hex')).toBe('7e49da68588e250dbb8bba190d2caa8ab3787cc0284bda1d8b2f805c4df742c9');
    expect(scripts()[0]).toBe(lib.toString('utf8'));
  });

  it('ships no borrower data: no seed list and no mobile numbers in the app code', () => {
    const app = scripts()[1]!;
    expect(app).not.toContain('SEED');
    expect(app).not.toMatch(/(?<!\d)[6-9]\d{9}(?!\d)/);
    expect(app).toContain('return cleanState({ loans: [] });'); // first run starts empty
  });

  it('bundles the core modules and app parts into one strict script that parses', () => {
    const app = scripts()[1]!;
    expect(app.startsWith("(() => {\n'use strict';")).toBe(true);
    for (const m of ['money', 'dates', 'model', 'merge', 'integrity', 'excel', 'state']) expect(app).toContain(`const __${m} = (() => {`);
    expect(app).not.toMatch(/^\s*(import|export)\s/m);
    expect(app).not.toMatch(/\b(eval|innerHTML\s*\+=|document\.write)\b/);
    expect(() => new Function(app)).not.toThrow();
  });

  it('caches every file the page needs for offline use, under a content-derived version', () => {
    const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
    expect(sw).toMatch(/const CACHE = 'loandesk-[0-9a-f]{12}'/);
    const files = JSON.parse(/const FILES = (\[[^\]]*\])/.exec(sw)![1]!) as string[];
    for (const f of files.filter((f) => f !== './')) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(files).toEqual(expect.arrayContaining(['./', 'index.html', 'manifest.webmanifest']));
  });

  it('self-hosts Inter (no remote fonts): both woff2 files ship, are cached and are the only font source', () => {
    const woff = ['inter-latin-wght-normal.woff2', 'inter-latin-ext-wght-normal.woff2'];
    const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
    for (const f of woff) {
      expect(readFileSync(join(dir, f)).subarray(0, 4).toString('latin1'), f).toBe('wOF2');
      expect(sw).toContain(`"${f}"`);
      expect(html).toContain(`url(${f})`);
    }
    expect(html).toMatch(/font-src 'self'[;"]/);
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|@import/);
  });

  it('has an installable manifest with 192 px, 512 px and maskable icons', () => {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.webmanifest'), 'utf8')) as {
      display: string; start_url: string; icons: { src: string; sizes: string; purpose: string }[];
    };
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('./');
    expect(m.icons.map((i) => `${i.sizes}/${i.purpose}`)).toEqual(['192x192/any', '512x512/any', '512x512/maskable']);
    for (const i of m.icons) expect(existsSync(join(dir, i.src))).toBe(true);
  });
});

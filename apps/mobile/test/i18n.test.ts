import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import ta from '../src/i18n/ta.json';

describe('translations', () => {
  it('Tamil defines exactly the English keys', () => {
    expect(Object.keys(ta).sort()).toEqual(Object.keys(en).sort());
  });

  it('every placeholder in English exists in Tamil', () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(en) as (keyof typeof en)[]) {
      expect(vars(ta[k]), k).toEqual(vars(en[k]));
    }
  });

  it('no empty strings', () => {
    for (const v of [...Object.values(en), ...Object.values(ta)]) expect(v.trim()).not.toBe('');
  });
});

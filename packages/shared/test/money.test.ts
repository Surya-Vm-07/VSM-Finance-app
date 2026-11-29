import { describe, expect, it } from 'vitest';
import {
  add, allocate, formatMinor, formatRs, minor, MoneyError, mulDiv, parseMajor, sub, toDecimalString, type Minor,
} from '../src/money';

const m = (n: number) => n as Minor;

describe('parseMajor', () => {
  it.each([
    ['1000', 100000],
    ['1,000', 100000],
    ['₹ 1,23,456.5', 12345650],
    ['Rs. 99/-', 9900],
    ['0.01', 1],
    ['12.', 1200],
    ['-250.75', -25075],
  ])('parses %s', (input, expected) => {
    expect(parseMajor(input)).toBe(expected);
  });

  it.each(['', 'abc', '1.234', '1e5', '--1', '12.3.4', '.'])('rejects %s', (input) => {
    expect(parseMajor(input)).toBeNull();
  });

  it('parses spreadsheet numbers without float drift', () => {
    expect(parseMajor(0.1 + 0.2)).toBe(30);
    expect(parseMajor(1234.5)).toBe(123450);
    expect(parseMajor(10.005)).toBeNull();
    expect(parseMajor(Number.NaN)).toBeNull();
  });
});

describe('arithmetic', () => {
  it('adds and subtracts exactly', () => {
    expect(add(m(10), m(20), m(30))).toBe(60);
    expect(sub(m(100), m(250))).toBe(-150);
  });

  it('refuses unsafe integers', () => {
    expect(() => minor(0.5)).toThrow(MoneyError);
    expect(() => add(m(9_000_000_000_00), m(9_000_000_000_00))).toThrow(MoneyError);
  });

  it('rounds percentages half-up with BigInt precision', () => {
    expect(mulDiv(m(20001), 50, 100)).toBe(10001);
    expect(mulDiv(m(333), 1, 3)).toBe(111);
    expect(mulDiv(m(-20001), 50, 100)).toBe(-10001);
  });

  it('allocates remainders so parts always sum to total', () => {
    expect(allocate(m(100), 3)).toEqual([34, 33, 33]);
    expect(allocate(m(-100), 3)).toEqual([-34, -33, -33]);
    const parts = allocate(m(2000000), 7);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(2000000);
  });
});

describe('formatting', () => {
  it('uses Indian grouping and hides zero paise', () => {
    expect(formatMinor(m(12345650))).toBe('₹1,23,456.50');
    expect(formatMinor(m(100000))).toBe('₹1,000');
    expect(formatMinor(m(-5))).toBe('−₹0.05');
    expect(formatMinor(m(100000), { paise: 'always' })).toBe('₹1,000.00');
    expect(formatRs(m(20000))).toBe('Rs. 200/-');
    expect(toDecimalString(m(-12345))).toBe('-123.45');
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/platform/secureStore';
import { isWeakPin, NO_LOCKOUT, onFailure, remainingLockMs } from '../src/security/lockoutPolicy';
import { Vault, VaultError } from '../src/security/vault';

const PROMPT = { title: 'Unlock', cancel: 'Use PIN' };
const PIN = '480913';

let store: MemoryStore;
let now: number;
let wipes: number;
let vault: Vault;

beforeEach(() => {
  store = new MemoryStore();
  now = Date.UTC(2026, 10, 29, 10, 0, 0);
  wipes = 0;
  vault = new Vault(store, {
    iterations: 1000, // production uses 600k; tests keep PBKDF2 cheap
    now: () => now,
    onWipe: async () => {
      wipes++;
    },
  });
});

describe('lockout policy', () => {
  it('escalates 30s at 5, 5min at 10, wipe at 15', () => {
    let s = NO_LOCKOUT;
    const kinds: string[] = [];
    for (let i = 0; i < 15; i++) {
      const r = onFailure(s, 0);
      s = r.next;
      kinds.push(r.outcome.kind === 'delay' ? `delay${r.outcome.ms / 1000}` : r.outcome.kind);
    }
    expect(kinds).toEqual([
      'retry', 'retry', 'retry', 'retry',
      'delay30', 'delay30', 'delay30', 'delay30', 'delay30',
      'delay300', 'delay300', 'delay300', 'delay300', 'delay300',
      'wipe',
    ]);
  });

  it('re-imposes the full delay when the clock is wound back', () => {
    const s = { failures: 5, lockedAt: 1_000_000, lockedUntil: 1_030_000 };
    expect(remainingLockMs(s, 1_010_000)).toBe(20_000);
    expect(remainingLockMs(s, 500_000)).toBe(30_000);
  });

  it('rejects guessable PINs', () => {
    for (const p of ['000000', '123456', '654321', '121212', '123123', '112233']) expect(isWeakPin(p)).toBe(true);
    expect(isWeakPin(PIN)).toBe(false);
  });
});

describe('vault', () => {
  it('provisions, then unlocks with PIN and biometric to the same key', async () => {
    const { key, biometric } = await vault.provision(PIN, { biometric: true, prompt: PROMPT });
    expect(biometric).toBe(true);
    const hex = key.hex();
    expect(hex).toMatch(/^[0-9a-f]{64}$/);

    const viaPin = await vault.unlockWithPin(PIN);
    expect(viaPin.ok && viaPin.key.hex()).toBe(hex);
    const viaBio = await vault.unlockWithBiometric(PROMPT);
    expect(viaBio.ok && viaBio.key.hex()).toBe(hex);
  });

  it('never stores the DEK or PIN in the clear', async () => {
    const { key } = await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    const everything = [...store.values.values()].join('\n');
    expect(everything).not.toContain(key.hex());
    expect(everything).not.toContain(PIN);
  });

  it('refuses weak or malformed PINs at setup', async () => {
    await expect(vault.provision('123456', { biometric: false, prompt: PROMPT })).rejects.toMatchObject({ code: 'WEAK_PIN' });
    await expect(vault.provision('12345', { biometric: false, prompt: PROMPT })).rejects.toBeInstanceOf(VaultError);
  });

  it('counts wrong PINs, locks out, and wipes on the 15th', async () => {
    await vault.provision(PIN, { biometric: true, prompt: PROMPT });
    for (let i = 1; i <= 4; i++) {
      expect(await vault.unlockWithPin('000001')).toMatchObject({ ok: false, reason: 'WRONG_PIN', attemptsBeforeWipe: 15 - i });
    }
    expect(await vault.unlockWithPin('000001')).toMatchObject({ reason: 'LOCKED', ms: 30_000 });
    // Even the right PIN is refused during the lock.
    expect(await vault.unlockWithPin(PIN)).toMatchObject({ reason: 'LOCKED' });
    now += 30_001;
    const ok = await vault.unlockWithPin(PIN);
    expect(ok.ok).toBe(true);
    expect((await vault.status()).failures).toBe(0);

    for (let i = 1; i <= 15; i++) {
      now += 10 * 60_000;
      await vault.unlockWithPin('999990');
    }
    expect(wipes).toBe(1);
    const st = await vault.status();
    expect(st.state).toBe('WIPED');
    expect(store.bio.size).toBe(0);
    expect(await vault.unlockWithPin(PIN)).toEqual({ ok: false, reason: 'WIPED' });
  });

  it('does not refund a guess if the counter record is deleted', async () => {
    await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    store.values.delete('vault.lockout');
    expect((await vault.status()).failures).toBe(10);
  });

  it('serialises concurrent attempts so each one is counted', async () => {
    await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    await Promise.all(Array.from({ length: 4 }, () => vault.unlockWithPin('000001')));
    expect((await vault.status()).failures).toBe(4);
  });

  it('disables a biometric slot invalidated by a new enrolment', async () => {
    await vault.provision(PIN, { biometric: true, prompt: PROMPT });
    store.nextBiometric = 'FAILED';
    expect(await vault.unlockWithBiometric(PROMPT)).toEqual({ ok: false, reason: 'INVALIDATED' });
    expect((await vault.status()).biometricEnabled).toBe(false);
    store.nextBiometric = 'ok';
    expect(await vault.unlockWithBiometric(PROMPT)).toEqual({ ok: false, reason: 'UNAVAILABLE' });
    expect((await vault.unlockWithPin(PIN)).ok).toBe(true);
  });

  it('a cancelled prompt changes nothing', async () => {
    await vault.provision(PIN, { biometric: true, prompt: PROMPT });
    store.nextBiometric = 'CANCELLED';
    expect(await vault.unlockWithBiometric(PROMPT)).toEqual({ ok: false, reason: 'CANCELLED' });
    expect((await vault.status()).biometricEnabled).toBe(true);
  });

  it('changes the PIN without changing the data key', async () => {
    const { key } = await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    const hex = key.hex();
    await vault.changePin(key, '730258');
    expect(await vault.unlockWithPin(PIN)).toMatchObject({ ok: false });
    const r = await vault.unlockWithPin('730258');
    expect(r.ok && r.key.hex()).toBe(hex);
  });

  it('destroys key bytes on demand', async () => {
    const { key } = await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    key.destroy();
    expect(key.destroyed).toBe(true);
    expect(() => key.hex()).toThrow();
  });

  it('can be set up again after a wipe once cleared by cloud sign-in', async () => {
    await vault.provision(PIN, { biometric: false, prompt: PROMPT });
    await vault.wipe();
    expect((await vault.status()).state).toBe('WIPED');
    await vault.clearWipe();
    expect((await vault.status()).state).toBe('UNPROVISIONED');
    await expect(vault.provision('730258', { biometric: false, prompt: PROMPT })).resolves.toBeDefined();
  });
});

import type { BiometricAvailability, BiometricPrompt, SecureStore } from '../platform/secureStore';
import { BiometricError } from '../platform/secureStore';
import { deriveKek, fromB64, fromHex, open, randomBytes, seal, toB64, toHex, wipeBytes, type Sealed } from './crypto';
import {
  isValidPin,
  isWeakPin,
  NO_LOCKOUT,
  onFailure,
  remainingLockMs,
  WIPE_AT,
  type LockoutState,
} from './lockoutPolicy';

/**
 * The vault guards the 256-bit SQLCipher data-encryption key (DEK).
 *
 * Two independent "slots" can release the DEK:
 *
 *  PIN slot        DEK sealed with AES-256-GCM under KEK = PBKDF2-SHA256(PIN,
 *                  salt, 600k). The sealed blob is stored through the secure
 *                  store, i.e. wrapped a second time by an Android Keystore
 *                  key, so a copy of app storage is useless off the device.
 *                  A wrong PIN is detected by the GCM tag: no PIN hash exists.
 *
 *  Biometric slot  DEK stored under a Keystore key that requires a fresh
 *                  Class 3 biometric for every decryption and is invalidated
 *                  if biometric enrolment changes.
 *
 * Wrong PINs escalate per lockoutPolicy.ts; the 15th wrong PIN destroys both
 * slots (crypto-shredding the database) and calls `onWipe`.
 */

const META_KEY = 'vault.meta';
const LOCKOUT_KEY = 'vault.lockout';
const WIPED_KEY = 'vault.wiped';
const BIO_SLOT = 'vault.dek';
const PIN_AAD = 'vsm-vault-v1|pin-slot';
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

interface VaultMeta {
  v: 1;
  createdAt: string;
  kdf: { alg: 'PBKDF2-SHA256'; iterations: number; salt: string };
  pinSlot: Sealed;
  biometric: boolean;
}

/** Holds the DEK bytes; call destroy() as soon as the database is closed. */
export class DataKey {
  #bytes: Uint8Array<ArrayBuffer> | null;
  constructor(bytes: Uint8Array<ArrayBuffer>) {
    if (bytes.length !== 32) throw new RangeError('DEK must be 32 bytes');
    this.#bytes = bytes;
  }
  /** SQLCipher passphrase form. */
  hex(): string {
    if (!this.#bytes) throw new Error('DataKey destroyed');
    return toHex(this.#bytes);
  }
  get destroyed(): boolean {
    return this.#bytes === null;
  }
  destroy(): void {
    wipeBytes(this.#bytes);
    this.#bytes = null;
  }
}

export type VaultState = 'UNPROVISIONED' | 'PROVISIONED' | 'WIPED';

export interface VaultStatus {
  state: VaultState;
  biometricEnabled: boolean;
  biometric: BiometricAvailability;
  failures: number;
  attemptsBeforeWipe: number;
  lockedForMs: number;
  hardwareBacked: boolean;
}

export type PinUnlockResult =
  | { ok: true; key: DataKey }
  | { ok: false; reason: 'WRONG_PIN'; attemptsBeforeDelay: number; attemptsBeforeWipe: number }
  | { ok: false; reason: 'LOCKED'; ms: number; attemptsBeforeWipe: number }
  | { ok: false; reason: 'WIPED' }
  | { ok: false; reason: 'NOT_PROVISIONED' };

export type BiometricUnlockResult =
  | { ok: true; key: DataKey }
  | { ok: false; reason: 'CANCELLED' | 'UNAVAILABLE' | 'LOCKED_OUT' | 'INVALIDATED' };

export class VaultError extends Error {
  override readonly name = 'VaultError';
  constructor(readonly code: 'INVALID_PIN' | 'WEAK_PIN' | 'NOT_PROVISIONED' | 'ALREADY_PROVISIONED', message: string) {
    super(message);
  }
}

export interface VaultOptions {
  iterations?: number;
  now?: () => number;
  /** Called after the key slots are destroyed: delete DB files, sign out. */
  onWipe: () => Promise<void>;
}

export class Vault {
  private readonly iterations: number;
  private readonly now: () => number;
  private readonly onWipe: () => Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: SecureStore, opts: VaultOptions) {
    this.iterations = opts.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
    this.now = opts.now ?? Date.now;
    this.onWipe = opts.onWipe;
  }

  /** Every state-changing operation runs one at a time (no racing double taps). */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async meta(): Promise<VaultMeta | null> {
    const raw = await this.store.get(META_KEY);
    return raw ? (JSON.parse(raw) as VaultMeta) : null;
  }

  private async lockout(): Promise<LockoutState> {
    const raw = await this.store.get(LOCKOUT_KEY);
    if (raw) return JSON.parse(raw) as LockoutState;
    // Provisioned but the counter vanished: someone deleted it to reset their
    // guesses. Resume conservatively at the 5-minute tier.
    return (await this.meta()) ? { failures: 10, lockedUntil: 0, lockedAt: 0 } : NO_LOCKOUT;
  }

  private saveLockout(s: LockoutState): Promise<void> {
    return this.store.set(LOCKOUT_KEY, JSON.stringify(s));
  }

  async status(): Promise<VaultStatus> {
    const [meta, wiped, biometric] = await Promise.all([
      this.meta(),
      this.store.get(WIPED_KEY),
      this.store.biometricAvailability(),
    ]);
    const lock = meta ? await this.lockout() : NO_LOCKOUT;
    return {
      state: wiped ? 'WIPED' : meta ? 'PROVISIONED' : 'UNPROVISIONED',
      biometricEnabled: !!meta?.biometric,
      biometric,
      failures: lock.failures,
      attemptsBeforeWipe: WIPE_AT - lock.failures,
      lockedForMs: remainingLockMs(lock, this.now()),
      hardwareBacked: this.store.hardwareBacked,
    };
  }

  static checkNewPin(pin: string): void {
    if (!isValidPin(pin)) throw new VaultError('INVALID_PIN', 'PIN must be exactly 6 digits');
    if (isWeakPin(pin)) throw new VaultError('WEAK_PIN', 'That PIN is too easy to guess');
  }

  private async sealPin(pin: string, dek: Uint8Array<ArrayBuffer>): Promise<Pick<VaultMeta, 'kdf' | 'pinSlot'>> {
    const salt = randomBytes(16);
    const kek = await deriveKek(pin, salt, this.iterations);
    return {
      kdf: { alg: 'PBKDF2-SHA256', iterations: this.iterations, salt: toB64(salt) },
      pinSlot: await seal(kek, dek, PIN_AAD),
    };
  }

  /** First-time setup. Returns the new DEK, already unlocked. */
  provision(pin: string, opts: { biometric: boolean; prompt: BiometricPrompt }): Promise<{ key: DataKey; biometric: boolean }> {
    return this.exclusive(async () => {
      Vault.checkNewPin(pin);
      if (await this.meta()) throw new VaultError('ALREADY_PROVISIONED', 'Vault already set up');
      const dek = randomBytes(32);
      const sealedPin = await this.sealPin(pin, dek);
      let biometric = false;
      if (opts.biometric && (await this.store.biometricAvailability()).strong) {
        try {
          await this.store.setBiometric(BIO_SLOT, toHex(dek), opts.prompt);
          biometric = true;
        } catch (e) {
          if (!(e instanceof BiometricError)) throw e;
        }
      }
      const meta: VaultMeta = { v: 1, createdAt: new Date(this.now()).toISOString(), ...sealedPin, biometric };
      await this.saveLockout(NO_LOCKOUT);
      await this.store.set(META_KEY, JSON.stringify(meta));
      await this.store.delete(WIPED_KEY);
      return { key: new DataKey(dek), biometric };
    });
  }

  unlockWithPin(pin: string): Promise<PinUnlockResult> {
    return this.exclusive(async () => {
      if (await this.store.get(WIPED_KEY)) return { ok: false, reason: 'WIPED' };
      const meta = await this.meta();
      if (!meta) return { ok: false, reason: 'NOT_PROVISIONED' };

      const state = await this.lockout();
      const waitMs = remainingLockMs(state, this.now());
      if (waitMs > 0) return { ok: false, reason: 'LOCKED', ms: waitMs, attemptsBeforeWipe: WIPE_AT - state.failures };

      // Count the attempt BEFORE the slow check: killing the app mid-check
      // must not refund the guess.
      const { next, outcome } = onFailure(state, this.now());
      await this.saveLockout(next);

      if (isValidPin(pin)) {
        try {
          const kek = await deriveKek(pin, fromB64(meta.kdf.salt), meta.kdf.iterations);
          const dek = await open(kek, meta.pinSlot, PIN_AAD);
          await this.saveLockout(NO_LOCKOUT);
          return { ok: true, key: new DataKey(dek) };
        } catch {
          // GCM authentication failed: wrong PIN (or a tampered slot).
        }
      }

      switch (outcome.kind) {
        case 'wipe':
          await this.wipeLocked();
          return { ok: false, reason: 'WIPED' };
        case 'delay':
          return { ok: false, reason: 'LOCKED', ms: outcome.ms, attemptsBeforeWipe: outcome.attemptsBeforeWipe };
        case 'retry':
          return {
            ok: false,
            reason: 'WRONG_PIN',
            attemptsBeforeDelay: outcome.attemptsBeforeDelay,
            attemptsBeforeWipe: outcome.attemptsBeforeWipe,
          };
      }
    });
  }

  unlockWithBiometric(prompt: BiometricPrompt): Promise<BiometricUnlockResult> {
    return this.exclusive(async () => {
      const meta = await this.meta();
      if (!meta?.biometric || (await this.store.get(WIPED_KEY))) return { ok: false, reason: 'UNAVAILABLE' };
      try {
        const hex = await this.store.getBiometric(BIO_SLOT, prompt);
        const key = new DataKey(fromHex(hex));
        await this.saveLockout(NO_LOCKOUT);
        return { ok: true, key };
      } catch (e) {
        if (!(e instanceof BiometricError)) throw e;
        if (e.reason === 'CANCELLED') return { ok: false, reason: 'CANCELLED' };
        if (e.reason === 'LOCKED_OUT') return { ok: false, reason: 'LOCKED_OUT' };
        if (e.reason === 'UNAVAILABLE') return { ok: false, reason: 'UNAVAILABLE' };
        // NOT_FOUND / FAILED: the Keystore key was invalidated (new enrolment)
        // or removed. Disable the slot; the user re-enables it after a PIN unlock.
        await this.store.deleteBiometric(BIO_SLOT);
        await this.store.set(META_KEY, JSON.stringify({ ...meta, biometric: false }));
        return { ok: false, reason: 'INVALIDATED' };
      }
    });
  }

  /** Requires an unlocked key: proves possession before the PIN can change. */
  changePin(key: DataKey, newPin: string): Promise<void> {
    return this.exclusive(async () => {
      Vault.checkNewPin(newPin);
      const meta = await this.meta();
      if (!meta) throw new VaultError('NOT_PROVISIONED', 'Vault not set up');
      const dek = fromHex(key.hex());
      try {
        const sealedPin = await this.sealPin(newPin, dek);
        await this.store.set(META_KEY, JSON.stringify({ ...meta, ...sealedPin }));
        await this.saveLockout(NO_LOCKOUT);
      } finally {
        wipeBytes(dek);
      }
    });
  }

  setBiometric(key: DataKey, enabled: boolean, prompt: BiometricPrompt): Promise<boolean> {
    return this.exclusive(async () => {
      const meta = await this.meta();
      if (!meta) throw new VaultError('NOT_PROVISIONED', 'Vault not set up');
      if (!enabled) {
        await this.store.deleteBiometric(BIO_SLOT);
        await this.store.set(META_KEY, JSON.stringify({ ...meta, biometric: false }));
        return false;
      }
      if (!(await this.store.biometricAvailability()).strong) return false;
      try {
        await this.store.setBiometric(BIO_SLOT, key.hex(), prompt);
      } catch (e) {
        if (e instanceof BiometricError) return false;
        throw e;
      }
      await this.store.set(META_KEY, JSON.stringify({ ...meta, biometric: true }));
      return true;
    });
  }

  /** Destroy both key slots (crypto-shred) and run the wipe hook. */
  wipe(): Promise<void> {
    return this.exclusive(() => this.wipeLocked());
  }

  private async wipeLocked(): Promise<void> {
    await this.store.set(WIPED_KEY, new Date(this.now()).toISOString());
    await this.store.deleteBiometric(BIO_SLOT);
    await this.store.delete(META_KEY);
    await this.store.delete(LOCKOUT_KEY);
    await this.onWipe();
  }

  /** After a fresh cloud sign-in following a wipe, allow setting up again. */
  clearWipe(): Promise<void> {
    return this.exclusive(() => this.store.delete(WIPED_KEY));
  }
}

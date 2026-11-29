import { Capacitor } from '@capacitor/core';
import { AccessControl, NativeBiometric } from '@capgo/capacitor-native-biometric';
import { open, seal } from '../security/crypto';

export type BiometricFailure = 'CANCELLED' | 'NOT_FOUND' | 'UNAVAILABLE' | 'LOCKED_OUT' | 'FAILED';

export class BiometricError extends Error {
  override readonly name = 'BiometricError';
  constructor(readonly reason: BiometricFailure, message: string) {
    super(message);
  }
}

export interface BiometricPrompt {
  title: string;
  subtitle?: string;
  cancel: string;
}

export interface BiometricAvailability {
  available: boolean;
  /** Class 3 (strong) biometric present: required for key-bound unlock. */
  strong: boolean;
  /** A screen lock (PIN/pattern/password) is set on the device. */
  deviceSecure: boolean;
}

/**
 * Key/value storage whose values are encrypted by a hardware-backed key.
 *
 * - `set/get`: Android Keystore AES-256-GCM (StrongBox when present), usable
 *   while the device is unlocked, no prompt.
 * - `setBiometric/getBiometric`: a separate Keystore key that requires a
 *   fresh Class 3 biometric for every decryption (CryptoObject-bound) and is
 *   invalidated when the user enrols a new fingerprint/face.
 */
export interface SecureStore {
  readonly kind: 'android-keystore' | 'web-dev' | 'memory';
  /** True when keys live in secure hardware (TEE/StrongBox). */
  readonly hardwareBacked: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  biometricAvailability(): Promise<BiometricAvailability>;
  setBiometric(key: string, value: string, prompt: BiometricPrompt): Promise<void>;
  getBiometric(key: string, prompt: BiometricPrompt): Promise<string>;
  hasBiometric(key: string): Promise<boolean>;
  deleteBiometric(key: string): Promise<void>;
}

// ------------------------------------------------------------------ Android

function mapBiometricError(e: unknown): BiometricError {
  const code = String((e as { code?: unknown }).code ?? '');
  const msg = e instanceof Error ? e.message : String(e);
  switch (code) {
    case '10':
    case '11':
    case '15':
    case '16':
    case '17':
      return new BiometricError('CANCELLED', msg);
    case '21':
      return new BiometricError('NOT_FOUND', msg);
    case '1':
    case '3':
    case '14':
      return new BiometricError('UNAVAILABLE', msg);
    case '2':
    case '4':
      return new BiometricError('LOCKED_OUT', msg);
    default:
      // Includes KeyPermanentlyInvalidatedException after a new enrolment.
      return new BiometricError('FAILED', msg);
  }
}

const NS = 'vsm.';

export class AndroidKeystoreStore implements SecureStore {
  readonly kind = 'android-keystore' as const;
  readonly hardwareBacked = true;

  async get(key: string): Promise<string | null> {
    const { isSaved } = await NativeBiometric.isDataSaved({ key: NS + key });
    if (!isSaved) return null;
    return (await NativeBiometric.getData({ key: NS + key })).value;
  }

  async set(key: string, value: string): Promise<void> {
    await NativeBiometric.setData({ key: NS + key, value, accessControl: AccessControl.NONE });
  }

  async delete(key: string): Promise<void> {
    const { isSaved } = await NativeBiometric.isDataSaved({ key: NS + key });
    if (isSaved) await NativeBiometric.deleteData({ key: NS + key });
  }

  async biometricAvailability(): Promise<BiometricAvailability> {
    try {
      const r = await NativeBiometric.isAvailable({ useFallback: false });
      return { available: r.isAvailable, strong: r.strongBiometryIsAvailable, deviceSecure: r.deviceIsSecure };
    } catch {
      return { available: false, strong: false, deviceSecure: false };
    }
  }

  async setBiometric(key: string, value: string, prompt: BiometricPrompt): Promise<void> {
    try {
      await NativeBiometric.setData({
        key: NS + 'bio.' + key,
        value,
        // Invalidated when biometric enrolment changes: a newly added
        // fingerprint cannot be used to open an existing vault.
        accessControl: AccessControl.BIOMETRY_CURRENT_SET,
        title: prompt.title,
        negativeButtonText: prompt.cancel,
      });
    } catch (e) {
      throw mapBiometricError(e);
    }
  }

  async getBiometric(key: string, prompt: BiometricPrompt): Promise<string> {
    try {
      const r = await NativeBiometric.getSecureData({
        key: NS + 'bio.' + key,
        title: prompt.title,
        ...(prompt.subtitle ? { subtitle: prompt.subtitle } : {}),
        negativeButtonText: prompt.cancel,
        maxAttempts: 5,
      });
      return r.value;
    } catch (e) {
      throw mapBiometricError(e);
    }
  }

  async hasBiometric(key: string): Promise<boolean> {
    return (await NativeBiometric.isDataSaved({ key: NS + 'bio.' + key })).isSaved;
  }

  async deleteBiometric(key: string): Promise<void> {
    if (await this.hasBiometric(key)) await NativeBiometric.deleteData({ key: NS + 'bio.' + key });
  }
}

// ------------------------------------------------------------------ Browser (development only)

/**
 * Development stand-in for running the UI in a desktop browser. Values are
 * AES-GCM encrypted under a non-extractable WebCrypto key kept in IndexedDB,
 * so they are not readable as plain text, but the key is not in secure
 * hardware. `hardwareBacked = false` makes the app show a warning banner.
 */
export class WebDevStore implements SecureStore {
  readonly kind = 'web-dev' as const;
  readonly hardwareBacked = false;
  private keyP: Promise<CryptoKey> | null = null;
  private dbP: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    this.dbP ??= new Promise((resolve, reject) => {
      const r = indexedDB.open('vsm-secure-dev', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('keys');
        r.result.createObjectStore('values');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error('IndexedDB unavailable'));
    });
    return this.dbP;
  }

  private async idb<T>(store: 'keys' | 'values', mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = op(tx.objectStore(store));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    });
  }

  private key(): Promise<CryptoKey> {
    this.keyP ??= (async () => {
      const existing = await this.idb<CryptoKey | undefined>('keys', 'readonly', (s) => s.get('master'));
      if (existing) return existing;
      const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await this.idb('keys', 'readwrite', (s) => s.put(k, 'master'));
      return k;
    })();
    return this.keyP;
  }

  async get(key: string): Promise<string | null> {
    const blob = await this.idb<string | undefined>('values', 'readonly', (s) => s.get(key));
    if (!blob) return null;
    const pt = await open(await this.key(), JSON.parse(blob) as { iv: string; ct: string }, key);
    return new TextDecoder().decode(pt);
  }

  async set(key: string, value: string): Promise<void> {
    const sealed = await seal(await this.key(), new TextEncoder().encode(value), key);
    await this.idb('values', 'readwrite', (s) => s.put(JSON.stringify(sealed), key));
  }

  async delete(key: string): Promise<void> {
    await this.idb('values', 'readwrite', (s) => s.delete(key));
  }

  async biometricAvailability(): Promise<BiometricAvailability> {
    return { available: false, strong: false, deviceSecure: false };
  }

  async setBiometric(): Promise<void> {
    throw new BiometricError('UNAVAILABLE', 'Biometrics are not available in the browser');
  }

  async getBiometric(): Promise<string> {
    throw new BiometricError('UNAVAILABLE', 'Biometrics are not available in the browser');
  }

  async hasBiometric(): Promise<boolean> {
    return false;
  }

  async deleteBiometric(): Promise<void> {}
}

// ------------------------------------------------------------------ Tests

export class MemoryStore implements SecureStore {
  readonly kind = 'memory' as const;
  readonly hardwareBacked = false;
  readonly values = new Map<string, string>();
  readonly bio = new Map<string, string>();
  /** Scripted result of the next biometric prompt. */
  nextBiometric: 'ok' | BiometricFailure = 'ok';
  biometric: BiometricAvailability = { available: true, strong: true, deviceSecure: true };

  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.values.set(key, value);
  }
  async delete(key: string) {
    this.values.delete(key);
  }
  async biometricAvailability() {
    return this.biometric;
  }
  async setBiometric(key: string, value: string) {
    if (!this.biometric.strong) throw new BiometricError('UNAVAILABLE', 'no biometrics');
    this.bio.set(key, value);
  }
  async getBiometric(key: string) {
    if (this.nextBiometric !== 'ok') throw new BiometricError(this.nextBiometric, 'scripted');
    const v = this.bio.get(key);
    if (v === undefined) throw new BiometricError('NOT_FOUND', 'missing');
    return v;
  }
  async hasBiometric(key: string) {
    return this.bio.has(key);
  }
  async deleteBiometric(key: string) {
    this.bio.delete(key);
  }
}

export function createSecureStore(): SecureStore {
  return Capacitor.getPlatform() === 'android' ? new AndroidKeystoreStore() : new WebDevStore();
}


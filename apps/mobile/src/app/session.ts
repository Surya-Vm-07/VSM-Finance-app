import type { SupabaseClient } from '@supabase/supabase-js';
import { cleanLine, uuidv7, toIsoTimestamp } from '@vsm/shared';
import {
  clearIdentity,
  createOrganization,
  loadIdentity,
  localIdentity,
  registerDevice,
  resolveCloudIdentity,
  saveIdentity,
  type Identity,
} from '../cloud/identity';
import { cloudConfigured, getSupabase } from '../cloud/supabase';
import { destroyDatabaseFiles, openDatabase, type OpenDatabase } from '../db/database';
import { getDeviceIdentity, type DeviceIdentity } from '../platform/device';
import { createSecureStore, type BiometricPrompt, type SecureStore } from '../platform/secureStore';
import { watchBackgroundLock } from '../security/autoLock';
import { Vault, type BiometricUnlockResult, type DataKey, type PinUnlockResult, type VaultStatus } from '../security/vault';
import type { LoanContext } from '../db/repositories/loanRepository';
import { SyncManager, type SyncReport } from '../sync/syncManager';
import { SyncScheduler } from '../sync/syncScheduler';
import { SupabaseTransport } from '../sync/transport';

export type Phase =
  | { name: 'booting' }
  | { name: 'fatal'; message: string }
  | { name: 'signIn'; wiped: boolean }
  | { name: 'createOrg' }
  | { name: 'setupPin' }
  | { name: 'locked'; status: VaultStatus }
  | { name: 'unlocked'; db: OpenDatabase; status: VaultStatus };

type Listener = () => void;
type SyncListener = (r: SyncReport) => void;

/**
 * Owns the security lifecycle:
 *   boot -> (sign in -> create org) -> set up PIN -> unlocked <-> locked
 * and the destructive path: 15 wrong PINs -> wiped -> sign in again.
 *
 * The decrypted database handle exists only in the `unlocked` phase. Locking
 * closes it (SQLCipher drops the key) and tells listeners to purge any
 * in-memory copies of ledger data (the query cache).
 */
export class Session {
  readonly store: SecureStore;
  readonly vault: Vault;
  readonly cloud: SupabaseClient | null;
  readonly cloudConfigured = cloudConfigured;
  private phase: Phase = { name: 'booting' };
  private listeners = new Set<Listener>();
  private lockListeners = new Set<Listener>();
  private stopAutoLock: (() => void) | null = null;
  private syncManager: SyncManager | null = null;
  private syncScheduler: SyncScheduler | null = null;
  private syncListeners = new Set<SyncListener>();
  device: DeviceIdentity | null = null;
  identity: Identity | null = null;

  constructor(store: SecureStore = createSecureStore()) {
    this.store = store;
    this.cloud = getSupabase(store);
    this.vault = new Vault(store, { onWipe: () => this.afterWipe() });
  }

  // ---------------------------------------------------------------- store plumbing
  getPhase = (): Phase => this.phase;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  /** Fired whenever decrypted data must leave memory (lock, wipe). */
  onLock(l: Listener): () => void {
    this.lockListeners.add(l);
    return () => this.lockListeners.delete(l);
  }

  private set(p: Phase): void {
    this.phase = p;
    for (const l of this.listeners) l();
  }

  // ---------------------------------------------------------------- sync
  /** True while unlocked with a cloud identity: the sync engine is running. */
  get syncEnabled(): boolean {
    return this.syncScheduler?.running ?? false;
  }

  /** Every finished sync run, including deferred and failed ones. */
  onSyncReport(l: SyncListener): () => void {
    this.syncListeners.add(l);
    return () => this.syncListeners.delete(l);
  }

  /** Force a sync now (ignores backoff). Null when sync is not running. */
  syncNow(): Promise<SyncReport | null> {
    return this.syncScheduler?.syncNow() ?? Promise.resolve(null);
  }

  lastSyncReport(): Promise<SyncReport | null> {
    return this.syncManager?.lastReport() ?? Promise.resolve(null);
  }

  private startSync(db: OpenDatabase): void {
    const id = this.identity;
    if (!this.cloud || id?.mode !== 'cloud') return;
    const manager = new SyncManager(db.driver, db.ledger, new SupabaseTransport(this.cloud), { orgId: id.orgId });
    manager.onReport((r) => {
      for (const l of this.syncListeners) l(r);
    });
    this.syncManager = manager;
    this.syncScheduler = new SyncScheduler(manager);
    this.syncScheduler.start();
  }

  /** Must complete before the driver closes. */
  private async stopSync(): Promise<void> {
    const s = this.syncScheduler;
    this.syncScheduler = null;
    this.syncManager = null;
    await s?.stop();
  }

  /** Who is acting, for repositories. Only valid while unlocked. */
  loanContext(): LoanContext {
    const id = this.identity;
    const device = this.device;
    if (!id || !device || this.phase.name !== 'unlocked') throw new Error('Not unlocked');
    return { orgId: id.orgId, userId: id.userId, deviceId: device.id, role: id.role, timeZone: id.timeZone, branchId: id.branchId };
  }

  get hardwareBacked(): boolean {
    return this.store.hardwareBacked;
  }

  biometricPrompt(title: string, cancel: string): BiometricPrompt {
    return { title, cancel };
  }

  // ---------------------------------------------------------------- boot
  async boot(): Promise<void> {
    try {
      this.device = await getDeviceIdentity(this.store);
      const status = await this.vault.status();
      if (status.state === 'WIPED') {
        await destroyDatabaseFiles();
        return this.set({ name: 'signIn', wiped: true });
      }
      this.identity = await loadIdentity(this.store);
      if (status.state === 'PROVISIONED') {
        return this.set(this.identity ? { name: 'locked', status } : { name: 'signIn', wiped: false });
      }
      if (this.identity) return this.set({ name: 'setupPin' });
      if (this.cloud) {
        const { data } = await this.cloud.auth.getSession();
        if (data.session) return this.afterCloudSignIn();
      }
      this.set({ name: 'signIn', wiped: false });
    } catch (e) {
      this.set({ name: 'fatal', message: e instanceof Error ? e.message : String(e) });
    }
  }

  // ---------------------------------------------------------------- sign-in
  async signInWithPassword(email: string, password: string): Promise<void> {
    const sb = this.requireCloud();
    const { error } = await sb.auth.signInWithPassword({ email: cleanLine(email, 254), password });
    if (error) throw new Error(error.message);
    await this.afterCloudSignIn();
  }

  async sendPhoneOtp(e164: string): Promise<void> {
    const { error } = await this.requireCloud().auth.signInWithOtp({ phone: `+${e164}` });
    if (error) throw new Error(error.message);
  }

  async verifyPhoneOtp(e164: string, code: string): Promise<void> {
    const { error } = await this.requireCloud().auth.verifyOtp({ phone: `+${e164}`, token: code, type: 'sms' });
    if (error) throw new Error(error.message);
    await this.afterCloudSignIn();
  }

  async startLocal(displayName: string, orgName: string): Promise<void> {
    await this.vault.clearWipe();
    this.identity = localIdentity(displayName, orgName);
    await saveIdentity(this.store, this.identity);
    this.set({ name: 'setupPin' });
  }

  async createOrg(input: { orgName: string; branchName: string; branchCode: string; displayName: string }): Promise<void> {
    await createOrganization(this.requireCloud(), input);
    await this.afterCloudSignIn();
  }

  private async afterCloudSignIn(): Promise<void> {
    const sb = this.requireCloud();
    await this.vault.clearWipe();
    const identity = await resolveCloudIdentity(sb);
    if (!identity) return this.set({ name: 'createOrg' });
    this.identity = identity;
    await saveIdentity(this.store, identity);
    if (this.device) await registerDevice(sb, identity, this.device);
    this.set({ name: 'setupPin' });
  }

  private requireCloud(): SupabaseClient {
    if (!this.cloud) throw new Error('Cloud sync is not configured in this build');
    return this.cloud;
  }

  // ---------------------------------------------------------------- vault
  async setupPin(pin: string, biometric: boolean, prompt: BiometricPrompt): Promise<void> {
    const { key } = await this.vault.provision(pin, { biometric, prompt });
    await this.open(key, true);
  }

  async unlockWithPin(pin: string): Promise<PinUnlockResult> {
    const r = await this.vault.unlockWithPin(pin);
    if (r.ok) await this.open(r.key, false);
    else if (r.reason === 'WIPED') {
      // afterWipe() already moved to sign-in.
    } else this.set({ name: 'locked', status: await this.vault.status() });
    return r;
  }

  async unlockWithBiometric(prompt: BiometricPrompt): Promise<BiometricUnlockResult> {
    const r = await this.vault.unlockWithBiometric(prompt);
    if (r.ok) await this.open(r.key, false);
    else this.set({ name: 'locked', status: await this.vault.status() });
    return r;
  }

  /** Re-authenticate with the current PIN to obtain the key for a sensitive change. */
  private async withCurrentPin<T>(pin: string, fn: (key: DataKey) => Promise<T>): Promise<T | PinUnlockResult> {
    const r = await this.vault.unlockWithPin(pin);
    if (!r.ok) {
      if (r.reason !== 'WIPED' && this.phase.name === 'unlocked') {
        this.set({ ...this.phase, status: await this.vault.status() });
      }
      return r;
    }
    try {
      return await fn(r.key);
    } finally {
      r.key.destroy();
    }
  }

  async changePin(currentPin: string, newPin: string): Promise<true | PinUnlockResult> {
    Vault.checkNewPin(newPin);
    const r = await this.withCurrentPin(currentPin, (key) => this.vault.changePin(key, newPin));
    return r === undefined ? true : r;
  }

  async setBiometric(currentPin: string, enabled: boolean, prompt: BiometricPrompt): Promise<boolean | PinUnlockResult> {
    const r = await this.withCurrentPin(currentPin, (key) => this.vault.setBiometric(key, enabled, prompt));
    if (this.phase.name === 'unlocked') this.set({ ...this.phase, status: await this.vault.status() });
    return r;
  }

  private async open(key: DataKey, firstRun: boolean): Promise<void> {
    try {
      const db = await openDatabase(key);
      // Idempotent: also completes a first run that crashed after the PIN was saved.
      await this.bootstrapLocalData(db, firstRun);
      this.stopAutoLock?.();
      this.stopAutoLock = watchBackgroundLock(() => void this.lock());
      const status = await this.vault.status();
      this.startSync(db); // before the phase change, so the first render sees sync state
      this.set({ name: 'unlocked', db, status });
    } catch (e) {
      key.destroy();
      this.set({ name: 'fatal', message: e instanceof Error ? e.message : String(e) });
    }
  }

  /**
   * First-open setup: record the org and, for local-only orgs, create the
   * branch row every loan needs. Runs on every open and does nothing once
   * `identity.org_id` is stored, so a first run interrupted after the vault
   * was provisioned (crash, closed tab, engine error) is completed on the
   * next unlock instead of leaving the database half set up.
   */
  private async bootstrapLocalData(db: OpenDatabase, firstRun: boolean): Promise<void> {
    const id = this.identity;
    if (!id) return;
    await db.driver.transaction(async (tx) => {
      const done = await tx.get<{ value: string }>(`SELECT value FROM kv WHERE key = 'identity.org_id'`);
      if (done) return;
      await tx.run(`INSERT INTO kv (key, value) VALUES ('identity.org_id', ?)`, [id.orgId]);
      if (id.mode === 'local') {
        const has = await tx.get<{ n: number }>('SELECT count(*) AS n FROM branches WHERE org_id = ?', [id.orgId]);
        if (!has?.n) {
          await tx.run('INSERT INTO branches (id, org_id, name, code, city) VALUES (?, ?, ?, ?, NULL)', [
            uuidv7(),
            id.orgId,
            'Main',
            'MAIN',
          ]);
        }
      }
      await tx.run('INSERT INTO local_audit (at, actor_id, action, detail) VALUES (?, ?, ?, ?)', [
        toIsoTimestamp(),
        id.userId,
        firstRun ? 'vault.provisioned' : 'vault.provisioned.resumed',
        JSON.stringify({ device: this.device?.id ?? null }),
      ]);
    });
  }

  private locking = false;

  async lock(): Promise<void> {
    if (this.phase.name !== 'unlocked' || this.locking) return;
    this.locking = true;
    try {
      await this.lockNow(this.phase.db);
    } finally {
      this.locking = false;
    }
  }

  private async lockNow(db: OpenDatabase): Promise<void> {
    this.stopAutoLock?.();
    this.stopAutoLock = null;
    await this.stopSync();
    for (const l of this.lockListeners) l();
    await db.driver.close();
    this.set({ name: 'locked', status: await this.vault.status() });
  }

  private async afterWipe(): Promise<void> {
    await this.stopSync();
    if (this.phase.name === 'unlocked') {
      for (const l of this.lockListeners) l();
      await this.phase.db.driver.close().catch(() => undefined);
    }
    this.stopAutoLock?.();
    this.stopAutoLock = null;
    await destroyDatabaseFiles();
    await clearIdentity(this.store);
    this.identity = null;
    if (this.cloud) await this.cloud.auth.signOut({ scope: 'local' }).catch(() => undefined);
    this.set({ name: 'signIn', wiped: true });
  }
}

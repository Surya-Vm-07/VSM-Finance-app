import type { SupabaseClient } from '@supabase/supabase-js';
import { asUuid, cleanLine, isUuid, ROLES, uuidv7, type Role, type Uuid } from '@vsm/shared';
import type { DeviceIdentity } from '../platform/device';
import type { SecureStore } from '../platform/secureStore';

const IDENTITY_KEY = 'identity';

/** Who is using this device, for which org, with which role. */
export interface Identity {
  mode: 'cloud' | 'local';
  userId: Uuid;
  orgId: Uuid;
  orgName: string;
  role: Role;
  branchId: Uuid | null;
  displayName: string;
  timeZone: string;
}

export async function loadIdentity(store: SecureStore): Promise<Identity | null> {
  const raw = await store.get(IDENTITY_KEY);
  if (!raw) return null;
  const v = JSON.parse(raw) as Partial<Identity>;
  if (!isUuid(v.userId) || !isUuid(v.orgId) || !v.role || !ROLES.includes(v.role)) return null;
  return v as Identity;
}

export function saveIdentity(store: SecureStore, id: Identity): Promise<void> {
  return store.set(IDENTITY_KEY, JSON.stringify(id));
}

export function clearIdentity(store: SecureStore): Promise<void> {
  return store.delete(IDENTITY_KEY);
}

/** Single-device mode for running without a backend. Everything stays on the phone. */
export function localIdentity(displayName: string, orgName: string): Identity {
  return {
    mode: 'local',
    userId: uuidv7(),
    orgId: uuidv7(),
    orgName: cleanLine(orgName, 120) || 'VSM Finance',
    role: 'OWNER',
    branchId: null,
    displayName: cleanLine(displayName, 120) || 'Owner',
    timeZone: 'Asia/Kolkata',
  };
}

interface MembershipRow {
  org_id: string;
  role: Role;
  branch_id: string | null;
  display_name: string;
  orgs: { name: string; time_zone: string } | null;
}

/**
 * Resolve the signed-in user's active membership. Returns null when the user
 * belongs to no organisation yet (onboarding creates one).
 */
export async function resolveCloudIdentity(sb: SupabaseClient): Promise<Identity | null> {
  const { data: auth, error: authErr } = await sb.auth.getUser();
  if (authErr || !auth.user) throw new Error(authErr?.message ?? 'Not signed in');
  const { data, error } = await sb
    .from('memberships')
    .select('org_id, role, branch_id, display_name, orgs(name, time_zone)')
    .eq('user_id', auth.user.id)
    .eq('active', true)
    .order('created_at', { ascending: true })
    .limit(1)
    .returns<MembershipRow[]>();
  if (error) throw new Error(error.message);
  const m = data?.[0];
  if (!m) return null;
  return {
    mode: 'cloud',
    userId: asUuid(auth.user.id),
    orgId: asUuid(m.org_id),
    orgName: m.orgs?.name ?? '',
    role: m.role,
    branchId: m.branch_id ? asUuid(m.branch_id) : null,
    displayName: m.display_name,
    timeZone: m.orgs?.time_zone ?? 'Asia/Kolkata',
  };
}

export async function createOrganization(
  sb: SupabaseClient,
  input: { orgName: string; branchName: string; branchCode: string; displayName: string },
): Promise<void> {
  const { error } = await sb.rpc('create_organization', {
    p_name: cleanLine(input.orgName, 120),
    p_branch_name: cleanLine(input.branchName, 120),
    p_branch_code: cleanLine(input.branchCode, 16).toUpperCase(),
    p_display_name: cleanLine(input.displayName, 120),
  });
  if (error) throw new Error(error.message);
}

/** Register this install so its writes pass `app.device_ok`. Idempotent. */
export async function registerDevice(sb: SupabaseClient, identity: Identity, device: DeviceIdentity): Promise<void> {
  const { error } = await sb.from('devices').insert({
    id: device.id,
    org_id: identity.orgId,
    user_id: identity.userId,
    label: device.label,
    platform: device.platform,
  });
  if (error && error.code !== '23505') throw new Error(error.message);
}

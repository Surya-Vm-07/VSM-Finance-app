import { Capacitor } from '@capacitor/core';
import { Device } from '@capacitor/device';
import { uuidv7, type Uuid, isUuid } from '@vsm/shared';
import type { SecureStore } from './secureStore';

const DEVICE_KEY = 'device.id';

export interface DeviceIdentity {
  id: Uuid;
  label: string;
  platform: 'android' | 'ios' | 'web';
}

/**
 * Stable per-install device id (not a hardware identifier). Stored in the
 * Keystore-backed store so it is wiped with the app and cannot be spoofed by
 * editing plain preferences. Every ledger entry carries it.
 */
export async function getDeviceIdentity(store: SecureStore): Promise<DeviceIdentity> {
  let id = await store.get(DEVICE_KEY);
  if (!isUuid(id)) {
    id = uuidv7();
    await store.set(DEVICE_KEY, id);
  }
  const platform = Capacitor.getPlatform() as DeviceIdentity['platform'];
  let label = 'Browser';
  try {
    const info = await Device.getInfo();
    label = [info.manufacturer, info.model].filter(Boolean).join(' ') || info.platform;
  } catch {
    // Device info is cosmetic.
  }
  return { id: id as Uuid, label: label.slice(0, 120), platform };
}

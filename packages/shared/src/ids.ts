/**
 * Identifiers.
 *
 * Every row is created offline on a device, so ids are client-generated
 * UUIDv7 (RFC 9562): 48-bit Unix-ms timestamp + randomness. They sort by
 * creation time, which keeps B-tree inserts append-friendly on both SQLite
 * and PostgreSQL, and they never collide across devices.
 */

declare const UuidBrand: unique symbol;
export type Uuid = string & { readonly [UuidBrand]: true };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isUuid(s: unknown): s is Uuid {
  return typeof s === 'string' && UUID_RE.test(s);
}

export function asUuid(s: string): Uuid {
  const v = s.toLowerCase();
  if (!isUuid(v)) throw new TypeError(`Not a UUID: ${s}`);
  return v;
}

let lastMs = 0;
let seq = 0;

/** UUIDv7 with a 12-bit monotonic counter for ids minted in the same millisecond. */
export function uuidv7(now: number = Date.now()): Uuid {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  if (now === lastMs) {
    seq = (seq + 1) & 0xfff;
  } else {
    lastMs = now;
    seq = (bytes[6]! & 0x0f) << 8 | bytes[7]!;
    seq &= 0x7ff; // leave headroom so the counter rarely wraps
  }
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms & 0xff;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = 0x70 | ((seq >> 8) & 0x0f);
  bytes[7] = seq & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` as Uuid;
}

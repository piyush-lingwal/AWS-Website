// ============================================================
// App devices — PURE logic (no framework or Node imports)
// ============================================================
//
// Validation of the device registration body, the "who may revoke" rule and
// the public shape of a device row. The push token is never returned to
// clients.
//
// Tested by tests/app/devices.test.ts.
//
// ============================================================
export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface DeviceInput {
  deviceName: string | null;
  osVersion: string | null;
  appVersion: string | null;
  /** undefined = leave the stored token alone; null = clear it. */
  expoPushToken: string | null | undefined;
  pushEnabled: boolean | undefined;
}

export interface DeviceRow {
  id: string;
  user_id: string;
  installation_id: string;
  auth_session_id: string | null;
  device_name: string | null;
  os_version: string | null;
  app_version: string | null;
  app_build: number | null;
  expo_push_token: string | null;
  push_enabled: boolean;
  user_label: string | null;
  created_at: string;
  last_seen_at: string;
  signed_out_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface DeviceDto {
  id: string;
  deviceName: string;
  osVersion: string | null;
  appVersion: string | null;
  appBuild: number | null;
  pushEnabled: boolean;
  hasPushToken: boolean;
  label: string | null;
  createdAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

const EXPO_TOKEN = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{8,64}\]$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isExpoPushToken(value: string): boolean {
  return EXPO_TOKEN.test(value);
}

function text(value: unknown, max: number, field: string): Validation<string | null> {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: `${field} must be text.` };
  const t = value.trim().replace(/\s+/g, " ");
  if (t.length === 0) return { ok: true, value: null };
  if (t.length > max || CONTROL_CHARS.test(t)) return { ok: false, error: `${field} must be at most ${max} characters.` };
  return { ok: true, value: t };
}

export function validateDeviceInput(body: unknown): Validation<DeviceInput> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Invalid request body." };
  }
  const b = body as Record<string, unknown>;
  const name = text(b.deviceName, 80, "deviceName");
  if (!name.ok) return name;
  const os = text(b.osVersion, 40, "osVersion");
  if (!os.ok) return os;
  const app = text(b.appVersion, 40, "appVersion");
  if (!app.ok) return app;
  let expoPushToken: string | null | undefined;
  if (b.expoPushToken === undefined) expoPushToken = undefined;
  else if (b.expoPushToken === null || b.expoPushToken === "") expoPushToken = null;
  else if (typeof b.expoPushToken === "string" && isExpoPushToken(b.expoPushToken.trim())) expoPushToken = b.expoPushToken.trim();
  else return { ok: false, error: "expoPushToken is not a valid Expo push token." };
  if (b.pushEnabled !== undefined && typeof b.pushEnabled !== "boolean") {
    return { ok: false, error: "pushEnabled must be true or false." };
  }
  return {
    ok: true,
    value: {
      deviceName: name.value,
      osVersion: os.value,
      appVersion: app.value,
      expoPushToken,
      pushEnabled: b.pushEnabled as boolean | undefined,
    },
  };
}

/** The owner may revoke their own device; a super admin may revoke any. */
export function canRevokeDevice(actor: { id: string; role: string }, device: { user_id: string }): boolean {
  return actor.role === "super_admin" || actor.id === device.user_id;
}

export function toDeviceDto(row: DeviceRow, currentInstallationId: string | null): DeviceDto {
  return {
    id: row.id,
    deviceName: row.device_name ?? "Android device",
    osVersion: row.os_version,
    appVersion: row.app_version,
    appBuild: row.app_build,
    pushEnabled: row.push_enabled,
    hasPushToken: !!row.expo_push_token,
    label: row.user_label,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    isCurrent: currentInstallationId !== null && row.installation_id === currentInstallationId,
  };
}

/** A device is "active" while it has not signed out and was not revoked. */
export function isDeviceActive(row: Pick<DeviceRow, "signed_out_at" | "revoked_at">): boolean {
  return !row.signed_out_at && !row.revoked_at;
}

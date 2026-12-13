// ============================================================
// Notification catalogue — PURE logic (no framework or Node imports)
// ============================================================
//
// Every notification the system can create: who receives it, which Android
// channel carries the push, and the exact title/body text. Text is built
// here, never taken from user input as a whole. Push payloads carry no
// e-mail addresses or phone numbers (the catalogue never uses them).
//
//   audience  admins        every dashboard admin and super admin
//             super_admins  super admins only
//   The person who caused the event is never notified (see notify.ts).
//   Muting a type (notification_preferences) stops the PUSH only; the inbox
//   still shows it.
//
// Tested by tests/notifications/catalogue.test.ts.
//
// ============================================================
export const MAX_TITLE = 120;
export const MAX_BODY = 500;
/** Notifications of a groupable type that arrive inside this window share one row. */
export const GROUP_WINDOW_MS = 10 * 60 * 1000;

export type NotificationAudience = "admins" | "super_admins" | "everyone";
export type PushChannel = "activity" | "admin_alerts";
export type NotificationParams = Record<string, string | number | null | undefined>;

interface Def {
  audience: NotificationAudience;
  channel: PushChannel;
  label: string;
  description: string;
  /** Same-type notifications inside GROUP_WINDOW_MS (and with the same group scope) collapse into one row. */
  grouped: boolean;
  /** In-app route the tap opens. */
  link: (p: NotificationParams) => string;
  title: (p: NotificationParams, count: number) => string;
  body: (p: NotificationParams, count: number) => string;
}

const s = (p: NotificationParams, key: string, fallback: string): string => {
  const v = p[key];
  if (typeof v === "string" && v.trim()) return v.trim().replace(/\s+/g, " ");
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return fallback;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const NOTIFICATION_TYPES = {
  application_new: {
    audience: "admins",
    channel: "activity",
    label: "New applications",
    description: "Someone applied through the registration form.",
    grouped: true,
    link: () => "/admin/registrations",
    title: (_p, n) => (n > 1 ? `${n} new applications` : "New application"),
    body: (p, n) => (n > 1 ? `${plural(n, "person", "people")} applied in the last few minutes.` : `${s(p, "name", "Someone")} applied to join.`),
  },
  media_uploaded: {
    audience: "admins",
    channel: "activity",
    label: "Media uploads",
    description: "A media team member finished uploading photos or videos.",
    grouped: true,
    link: () => "/admin/media",
    title: (_p, n) => (n > 1 ? "New media uploaded" : "Media uploaded"),
    body: (p, n) =>
      `${s(p, "uploader", "A media member")} uploaded ${plural(n, "item", "items")} to ${s(p, "eventName", "an event")}.`,
  },
  attendance_changed: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Attendance changes",
    description: "The attendance switch or the active event changed.",
    grouped: false,
    link: () => "/admin/events",
    title: () => "Attendance settings changed",
    body: (p) => `${s(p, "actor", "An admin")} ${s(p, "change", "changed the attendance settings")}.`,
  },
  registration_changed: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Registration switch",
    description: "Registrations were turned on or off.",
    grouped: false,
    link: () => "/admin/registrations",
    title: (p) => `Registrations ${s(p, "state", "changed")}`,
    body: (p) => `${s(p, "actor", "An admin")} turned registrations ${s(p, "state", "on or off")}.`,
  },
  event_deleted: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Events deleted",
    description: "An event, or every event, was deleted.",
    grouped: false,
    link: () => "/admin/events",
    title: (p) => (p.all ? "All events deleted" : "Event deleted"),
    body: (p) =>
      p.all ? `${s(p, "actor", "An admin")} deleted all events.` : `${s(p, "actor", "An admin")} deleted the event “${s(p, "eventName", "an event")}”.`,
  },
  bulk_deleted: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Bulk deletions",
    description: "Many records were deleted at once.",
    grouped: false,
    link: () => "/admin/more/activity",
    title: () => "Bulk delete",
    body: (p) => `${s(p, "actor", "An admin")} deleted ${s(p, "summary", "several records")}.`,
  },
  application_deleted: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Applications deleted",
    description: "An application and its resume were deleted.",
    grouped: false,
    link: () => "/admin/registrations",
    title: () => "Application deleted",
    body: (p) => `${s(p, "actor", "An admin")} deleted the application of ${s(p, "name", "an applicant")}.`,
  },
  media_account_changed: {
    audience: "super_admins",
    channel: "admin_alerts",
    label: "Media accounts",
    description: "A media account was created, activated, deactivated, reset or deleted.",
    grouped: false,
    link: () => "/admin/more/media-accounts",
    title: (p) => `Media account ${s(p, "change", "changed")}`,
    body: (p) => `${s(p, "actor", "An admin")} ${s(p, "change", "changed")} the media account of ${s(p, "member", "a member")}.`,
  },
  app_update: {
    audience: "everyone",
    channel: "activity",
    label: "App updates",
    description: "A new app version or update is ready to install.",
    grouped: false,
    link: () => "/app-update",
    title: (p) => (p.kind === "ota" ? "SBG Admin update ready" : `SBG Admin ${s(p, "version", "update")} is available`),
    body: (p) =>
      p.kind === "ota"
        ? "A new update is ready. Open the app and restart to apply it."
        : p.mandatory
          ? "This update is required. Open the app to download it."
          : "A new version is ready. Open the app to download it.",
  },
} satisfies Record<string, Def>;
export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export const NOTIFICATION_TYPE_LIST = Object.keys(NOTIFICATION_TYPES) as NotificationType[];

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(NOTIFICATION_TYPES, value);
}

const def = (type: NotificationType): Def => NOTIFICATION_TYPES[type] as Def;

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export interface BuiltNotification {
  title: string;
  body: string;
  link: string;
  channel: PushChannel;
}

/** Final text for one notification. `count` is the group size (1 when not grouped). */
export function buildNotification(type: NotificationType, params: NotificationParams, count = 1): BuiltNotification {
  const d = def(type);
  const n = d.grouped ? Math.max(1, Math.floor(count)) : 1;
  return {
    title: clip(d.title(params, n), MAX_TITLE),
    body: clip(d.body(params, n), MAX_BODY),
    link: d.link(params),
    channel: d.channel,
  };
}

export const audienceOf = (type: NotificationType): NotificationAudience => def(type).audience;
export const isGrouped = (type: NotificationType): boolean => def(type).grouped;

/** One row per (type, scope) per 10-minute window; unique per recipient in the table. */
export function groupKeyFor(type: NotificationType, scope: string, nowMs: number): string {
  const bucket = Math.floor(nowMs / GROUP_WINDOW_MS);
  return `${type}:${scope.slice(0, 80)}:${bucket}`;
}

export interface PreferenceInfo {
  type: NotificationType;
  label: string;
  description: string;
  audience: NotificationAudience;
  channel: PushChannel;
}

/** The types a user can see and mute: their own audience only. */
export function preferenceTypesFor(role: string): PreferenceInfo[] {
  return NOTIFICATION_TYPE_LIST.filter((t) => {
    const audience = def(t).audience;
    return audience === "everyone" || role === "super_admin" || (role === "admin" && audience === "admins");
  }).map((t) => ({
    type: t,
    label: def(t).label,
    description: def(t).description,
    audience: def(t).audience,
    channel: def(t).channel,
  }));
}
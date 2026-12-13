// ============================================================
// Audit actions — PURE logic (no framework or Node imports)
// ============================================================
//
// One catalogue of everything that is written to public.audit_logs, the
// human sentence for each (describe), and the metadata sanitiser that makes
// sure secrets never reach the table (sanitizeMetadata).
//
// Rules:
//   - metadata never contains passwords, tokens, secrets or cookies
//   - strings are cut to 200 characters, arrays to 20 items, depth to 4
//   - the serialised metadata stays within 4 KB
//
// Tested by tests/audit/actions.test.ts. recordAudit() lives in record.ts.
//
// ============================================================

export const MAX_METADATA_STRING = 200;
export const MAX_METADATA_BYTES = 4096;
const MAX_ARRAY_ITEMS = 20;
const MAX_DEPTH = 4;

type Meta = Record<string, unknown>;

interface ActionDef {
  /** audit_logs.resource_type */
  resourceType: string;
  /** Short name for filters and chips. */
  label: string;
  /** Builds the sentence shown in the activity log. */
  sentence: (m: Meta) => string;
}

const str = (m: Meta, key: string): string | null => {
  const v = m[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const num = (m: Meta, key: string): number | null => {
  const v = m[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const quoted = (v: string | null): string | null => (v ? `“${v}”` : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function named(verb: string, noun: string, key = "name") {
  return (m: Meta) => {
    const q = quoted(str(m, key));
    return q ? `${verb} ${noun} ${q}` : `${verb} ${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
  };
}

function counted(verb: string, one: string, many: string, prep: string) {
  return (m: Meta) => {
    const n = num(m, "count");
    const ev = quoted(str(m, "eventName"));
    const head = n === null ? `${verb} ${many}` : `${verb} ${plural(n, one, many)}`;
    return ev ? `${head} ${prep} ${ev}` : head;
  };
}

export const AUDIT_ACTIONS = {
  "event.create": { resourceType: "event", label: "Event created", sentence: named("Created", "event") },
  "event.update": { resourceType: "event", label: "Event updated",
    sentence: (m) => {
      const q = quoted(str(m, "name"));
      const fields = Array.isArray(m.fields) ? m.fields : [];
      if (typeof m.attendanceOpen === "boolean" && fields.length === 1 && fields[0] === "attendance_open") {
        return `Turned attendance ${m.attendanceOpen ? "on" : "off"}${q ? ` for ${q}` : ""}`;
      }
      return named("Updated", "event")(m);
    },
  },
  "event.delete": { resourceType: "event", label: "Event deleted", sentence: named("Deleted", "event") },
  "event.participants_import": {
    resourceType: "event",
    label: "Attendees imported",
    sentence: counted("Imported", "attendee", "attendees", "into"),
  },
  "participant.delete": {
    resourceType: "participant",
    label: "Participant removed",
    sentence: (m) => {
      const ev = quoted(str(m, "eventName"));
      return ev ? `Removed a participant from ${ev}` : "Removed a participant";
    },
  },
  "organiser.add": { resourceType: "event", label: "Organisers added", sentence: counted("Added", "organiser", "organisers", "to") },
  "organiser.remove": { resourceType: "event", label: "Organiser removed", sentence: counted("Removed", "organiser", "organisers", "from") },
  "volunteer.add": { resourceType: "event", label: "Volunteers added", sentence: counted("Added", "volunteer", "volunteers", "to") },
  "volunteer.remove": { resourceType: "event", label: "Volunteer removed", sentence: counted("Removed", "volunteer", "volunteers", "from") },
  "certificate.excellence_issue": {
    resourceType: "certificate",
    label: "Excellence certificate issued",
    sentence: (m) => {
      const who = quoted(str(m, "participantName"));
      const ev = quoted(str(m, "eventName"));
      return `Issued an excellence certificate${who ? ` to ${who}` : ""}${ev ? ` for ${ev}` : ""}`;
    },
  },
  "certificate.email_send": {
    resourceType: "certificate",
    label: "Certificate emails sent",
    sentence: (m) => {
      const n = num(m, "count");
      const ev = quoted(str(m, "eventName"));
      return `Sent ${n === null ? "certificate emails" : plural(n, "certificate email", "certificate emails")}${ev ? ` for ${ev}` : ""}`;
    },
  },
  "bulk.delete": {
    resourceType: "bulk",
    label: "Bulk delete",
    sentence: (m) => {
      const n = num(m, "count");
      const kind = str(m, "kind");
      if (n === null) return kind ? `Bulk deleted ${kind}` : "Bulk deleted records";
      return `Bulk deleted ${kind ? `${n} ${kind}` : plural(n, "record", "records")}`;
    },
  },
  "portal_config.update": { resourceType: "portal_config", label: "Portal settings changed", sentence: () => "Changed the attendance portal settings" },
  "team_member.create": { resourceType: "team_member", label: "Team member added", sentence: named("Added", "team member") },
  "team_member.update": { resourceType: "team_member", label: "Team member updated", sentence: named("Updated", "team member") },
  "team_member.delete": { resourceType: "team_member", label: "Team member deleted", sentence: named("Deleted", "team member") },
  "team_member.bulk_import": {
    resourceType: "team_member",
    label: "Team imported",
    sentence: (m) => {
      const n = num(m, "count");
      return n === null ? "Imported team members" : `Imported ${plural(n, "team member", "team members")}`;
    },
  },
  "team_member.photo_upload": { resourceType: "team_member", label: "Team photo uploaded", sentence: () => "Uploaded a team member photo" },
  "top_performer.create": { resourceType: "top_performer", label: "Top performer added", sentence: counted("Added", "top performer", "top performers", "to") },
  "top_performer.import": { resourceType: "top_performer", label: "Top performers imported", sentence: counted("Imported", "top performer", "top performers", "for") },
  "top_performer.delete": { resourceType: "top_performer", label: "Top performer removed", sentence: () => "Removed a top performer" },
  "top_performer.issue": {
    resourceType: "top_performer",
    label: "Top performer certificate issued",
    sentence: (m) => {
      const who = quoted(str(m, "participantName"));
      return who ? `Issued a top performer certificate to ${who}` : "Issued a top performer certificate";
    },
  },
  "registration.update": {
    resourceType: "site_config",
    label: "Registration switch",
    sentence: (m) => {
      const to = str(m, "to");
      return to === "open" ? "Turned registrations on" : to === "closed" ? "Turned registrations off" : to === "upcoming" ? "Set registrations to upcoming" : "Changed the registration settings";
    },
  },
  "application.review": {
    resourceType: "application",
    label: "Application reviewed",
    sentence: (m) => {
      const status = str(m, "reviewStatus");
      const who = quoted(str(m, "name"));
      return status ? `Marked ${who ? `the application of ${who}` : "an application"} as ${status}` : `Updated the review of ${who ? `the application of ${who}` : "an application"}`;
    },
  },
  "application.delete": {
    resourceType: "application",
    label: "Application deleted",
    sentence: (m) => {
      const who = quoted(str(m, "name"));
      return who ? `Deleted the application of ${who}` : "Deleted an application";
    },
  },
  "application.delete_all": {
    resourceType: "application",
    label: "Deleted all registrations",
    sentence: (m) => {
      const n = num(m, "count");
      return n === null ? "Deleted all registrations" : `Deleted all registrations (${plural(n, "application", "applications")})`;
    },
  },
  "media_user.create": { resourceType: "media_member", label: "Media account created", sentence: (m) => { const q = quoted(str(m, "email")); return q ? `Created a media account for ${q}` : "Created a media account"; } },
  "media_user.update": {
    resourceType: "media_member",
    label: "Media account changed",
    sentence: (m) => {
      const who = quoted(str(m, "email"));
      const change = str(m, "change");
      const what =
        change === "activate" ? "Activated" : change === "deactivate" ? "Deactivated" : change === "reset_password" ? "Reset the password of" : "Updated";
      return `${what} media account${who ? ` ${who}` : ""}`;
    },
  },
  "media_user.delete": { resourceType: "media_member", label: "Media account deleted", sentence: (m) => { const q = quoted(str(m, "email")); return q ? `Deleted the media account ${q}` : "Deleted a media account"; } },
  "event.cover_change": {
    resourceType: "event",
    label: "Changed event cover",
    sentence: (m) => {
      const q = quoted(str(m, "eventName"));
      return q ? `Changed the cover of ${q}` : "Changed an event cover";
    },
  },
  "media_account.password_change": { resourceType: "media_member", label: "Password changed", sentence: () => "Changed their own password" },
  "media.drive_import": {
    resourceType: "media_item",
    label: "Drive media imported",
    sentence: counted("Imported", "item", "items", "into"),
  },
  "media.drive_remove": { resourceType: "media_item", label: "Drive media removed", sentence: counted("Removed", "Drive item", "Drive items", "from") },
  "media.items_clear": { resourceType: "media_item", label: "Event media cleared", sentence: counted("Deleted", "media item", "media items", "from") },
  "media.item_update": { resourceType: "media_item", label: "Media item updated", sentence: () => "Updated a media item" },
  "media.item_delete": { resourceType: "media_item", label: "Media item deleted", sentence: () => "Deleted a media item" },
  "media.upload_complete": { resourceType: "media_item", label: "Media uploaded", sentence: counted("Uploaded", "media item", "media items", "to") },
  "admin_user.create": {
    resourceType: "admin_user",
    label: "Created admin account",
    sentence: (m) => {
      const email = quoted(str(m, "email"));
      const as = m.role === "super_admin" ? "Super admin" : m.role === "admin" ? "Admin" : null;
      return `Created an admin account${email ? ` for ${email}` : ""}${as ? ` (as ${as})` : ""}`;
    },
  },
  "app_release.announce": {
    resourceType: "app_release",
    label: "Update announced",
    sentence: (m) => {
      const version = str(m, "versionName");
      const what = m.kind === "ota" ? "an over-the-air update" : version ? `app version ${version}` : "an app version";
      const n = num(m, "created");
      return n === null ? `Announced ${what}` : `Announced ${what} (${plural(n, "person", "people")} notified)`;
    },
  },
} satisfies Record<string, ActionDef>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function isAuditAction(value: string): value is AuditAction {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTIONS, value);
}

/** The sentence shown in the activity log. Unknown actions show their raw name. */
export function describe(action: string, metadata: unknown): string {
  if (!isAuditAction(action)) return action;
  const m: Meta = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? (metadata as Meta) : {};
  return (AUDIT_ACTIONS[action] as ActionDef).sentence(m);
}

// ---------- metadata sanitiser ----------

const SECRET_KEY = /password|passwd|token|secret|authorization|api[_-]?key|cookie|credential/i;

function cut(s: string): string {
  return s.length > MAX_METADATA_STRING ? s.slice(0, MAX_METADATA_STRING - 1) + "…" : s;
}

function clean(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
      return cut(value);
    case "number":
      return Number.isFinite(value) ? value : null;
    case "boolean":
      return value;
    case "bigint":
      return cut(value.toString());
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
  }
  const obj = value as object;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (seen.has(obj) || depth >= MAX_DEPTH) return undefined;
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj
        .slice(0, MAX_ARRAY_ITEMS)
        .map((v) => clean(v, depth + 1, seen))
        .filter((v) => v !== undefined);
    }
    const out: Meta = {};
    for (const [k, v] of Object.entries(obj as Meta)) {
      if (SECRET_KEY.test(k)) continue;
      const c = clean(v, depth + 1, seen);
      if (c !== undefined) out[k] = c;
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/** Returns a copy that is safe to store: no secrets, bounded size. Never throws. */
export function sanitizeMetadata(input: unknown): Meta {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  let cleaned: Meta;
  try {
    cleaned = clean(input, 0, new WeakSet()) as Meta;
  } catch {
    return {};
  }
  if (bytes(cleaned) <= MAX_METADATA_BYTES) return cleaned;

  const out: Meta = {};
  const reserve = bytes({ _truncated: true });
  for (const [k, v] of Object.entries(cleaned)) {
    if (bytes({ ...out, [k]: v }) + reserve > MAX_METADATA_BYTES) continue;
    out[k] = v;
  }
  out._truncated = true;
  return out;
}

// ============================================================
// notify() — create inbox rows for an event. PURE: dependencies are injected.
// ============================================================
//
//   - recipients come from the audience of the type; the ACTOR IS NEVER
//     notified, even when they belong to the audience
//   - groupable types collapse into one row per recipient per 10-minute
//     window (group_key), whose count goes up and which becomes unread again.
//     The database adds to the count (deps.bump), then the text is rewritten
//     only while the row still has that count, so concurrent requests neither
//     lose increments nor leave older text behind
//   - NEVER throws: a failure is reported through deps.warn and the caller's
//     main operation carries on
//   - deps.deliver (push) is called once with every row that was created or
//     updated; its failure is also swallowed
//
// Tested by tests/notifications/notify.test.ts. The real dependencies live in
// lib/notifications/server.ts.
//
// ============================================================
import {
  audienceOf,
  buildNotification,
  groupKeyFor,
  isGrouped,
  type NotificationAudience,
  type NotificationParams,
  type NotificationType,
  type PushChannel,
} from "./catalogue.ts";

export interface NotificationRow {
  id: string;
  recipient_id: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  channel: PushChannel;
  group_count: number;
}

export interface NewNotification {
  recipient_id: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  actor_id: string | null;
  group_key: string | null;
  group_count: number;
}

export interface NotifyDeps {
  now: () => number;
  listRecipients: (audience: NotificationAudience) => Promise<string[]>;
  findByGroupKey: (recipientId: string, groupKey: string) => Promise<{ id: string; group_count: number } | null>;
  insert: (row: NewNotification) => Promise<{ id: string } | null>;
  /** Atomically add `increment` to the count and make the row unread again. Returns the new count; null when the row is gone. */
  bump: (id: string, increment: number) => Promise<{ group_count: number } | null>;
  /** Write the text for `groupCount`; does nothing when the row's count has moved on (a newer writer owns the text). */
  setGroupText: (id: string, groupCount: number, text: { title: string; body: string }) => Promise<void>;
  /** Push delivery; optional. */
  deliver?: (rows: NotificationRow[]) => Promise<void>;
  warn?: (message: string, err?: unknown) => void;
}

export interface NotifyInput {
  type: NotificationType;
  /** The user who caused the event; never notified. */
  actorId: string | null;
  params: NotificationParams;
  /** Groups only notifications with the same scope, e.g. "<eventId>:<uploaderId>". */
  groupScope?: string;
  /** How much this event adds to a group (e.g. number of uploaded files). Default 1. */
  increment?: number;
  /**
   * Makes the event idempotent: stored as group_key, so a recipient who already
   * has a row with this key is skipped (no bump, no push). Max 80 characters.
   */
  dedupeKey?: string;
}

export interface NotifyResult {
  recipients: number;
  created: number;
  grouped: number;
  /** Recipients skipped because their row for `dedupeKey` already existed. */
  duplicates: number;
  /** Recipients whose row could not be created (for example a schema that is not updated yet). */
  failed: number;
}

/** Fold `increment` into an existing group row. Returns the row to push, or null when the row is gone. */
async function bumpGroup(
  deps: NotifyDeps,
  id: string,
  recipientId: string,
  input: NotifyInput,
  increment: number
): Promise<NotificationRow | null> {
  const bumped = await deps.bump(id, increment);
  if (!bumped) return null;
  const built = buildNotification(input.type, input.params, bumped.group_count);
  await deps.setGroupText(id, bumped.group_count, { title: built.title, body: built.body });
  return { id, recipient_id: recipientId, type: input.type, ...built, group_count: bumped.group_count };
}

export async function notify(deps: NotifyDeps, input: NotifyInput): Promise<NotifyResult> {
  const result: NotifyResult = { recipients: 0, created: 0, grouped: 0, duplicates: 0, failed: 0 };
  try {
    const all = await deps.listRecipients(audienceOf(input.type));
    const recipients = [...new Set(all)].filter((id) => id && id !== input.actorId);
    result.recipients = recipients.length;
    if (recipients.length === 0) return result;

    const grouped = isGrouped(input.type);
    const increment = Math.max(1, Math.floor(input.increment ?? 1));
    const dedupeKey = input.dedupeKey ? input.dedupeKey.slice(0, 80) : null;
    const groupKey = dedupeKey ?? (grouped ? groupKeyFor(input.type, input.groupScope ?? "all", deps.now()) : null);
    const delivered: NotificationRow[] = [];

    for (const recipientId of recipients) {
      try {
        const existing = groupKey ? await deps.findByGroupKey(recipientId, groupKey) : null;
        if (existing && dedupeKey) {
          result.duplicates++;
          continue;
        }
        if (existing) {
          const row = await bumpGroup(deps, existing.id, recipientId, input, increment);
          if (row) {
            result.grouped++;
            delivered.push(row);
          }
          continue;
        }
        const built = buildNotification(input.type, input.params, increment);
        const inserted = await deps.insert({
          recipient_id: recipientId,
          type: input.type,
          title: built.title,
          body: built.body,
          link: built.link,
          actor_id: input.actorId,
          group_key: groupKey,
          group_count: increment,
        });
        if (inserted) {
          result.created++;
          delivered.push({ id: inserted.id, recipient_id: recipientId, type: input.type, ...built, group_count: increment });
        } else if (dedupeKey) {
          // Lost a race on (recipient_id, group_key) for an idempotent event: the winner already announced it.
          result.duplicates++;
        } else if (groupKey) {
          // Lost a race on (recipient_id, group_key): fold into the row that won.
          const winner = await deps.findByGroupKey(recipientId, groupKey);
          const row = winner ? await bumpGroup(deps, winner.id, recipientId, input, increment) : null;
          if (row) {
            result.grouped++;
            delivered.push(row);
          }
        }
      } catch (err) {
        result.failed++;
        deps.warn?.(`notify: could not notify ${recipientId}`, err);
      }
    }

    if (deps.deliver && delivered.length > 0) {
      try {
        await deps.deliver(delivered);
      } catch (err) {
        deps.warn?.("notify: push delivery failed", err);
      }
    }
  } catch (err) {
    deps.warn?.("notify: failed", err);
  }
  return result;
}
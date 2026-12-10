// ============================================================
// notify() — create inbox rows for an event. PURE: dependencies are injected.
// ============================================================
//
//   - recipients come from the audience of the type; the ACTOR IS NEVER
//     notified, even when they belong to the audience
//   - groupable types collapse into one row per recipient per 10-minute
//     window (group_key), whose count goes up and which becomes unread again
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
  /** Raise the count, rewrite the text and make the row unread again. */
  bump: (id: string, patch: { title: string; body: string; group_count: number }) => Promise<boolean>;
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
}

export interface NotifyResult {
  recipients: number;
  created: number;
  grouped: number;
}

export async function notify(deps: NotifyDeps, input: NotifyInput): Promise<NotifyResult> {
  const result: NotifyResult = { recipients: 0, created: 0, grouped: 0 };
  try {
    const all = await deps.listRecipients(audienceOf(input.type));
    const recipients = [...new Set(all)].filter((id) => id && id !== input.actorId);
    result.recipients = recipients.length;
    if (recipients.length === 0) return result;

    const grouped = isGrouped(input.type);
    const increment = Math.max(1, Math.floor(input.increment ?? 1));
    const groupKey = grouped ? groupKeyFor(input.type, input.groupScope ?? "all", deps.now()) : null;
    const delivered: NotificationRow[] = [];

    for (const recipientId of recipients) {
      try {
        const existing = groupKey ? await deps.findByGroupKey(recipientId, groupKey) : null;
        if (existing) {
          const count = existing.group_count + increment;
          const built = buildNotification(input.type, input.params, count);
          if (await deps.bump(existing.id, { title: built.title, body: built.body, group_count: count })) {
            result.grouped++;
            delivered.push({ id: existing.id, recipient_id: recipientId, type: input.type, ...built, group_count: count });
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
        } else if (groupKey) {
          // Lost a race on (recipient_id, group_key): fold into the row that won.
          const winner = await deps.findByGroupKey(recipientId, groupKey);
          if (winner) {
            const count = winner.group_count + increment;
            const b = buildNotification(input.type, input.params, count);
            if (await deps.bump(winner.id, { title: b.title, body: b.body, group_count: count })) {
              result.grouped++;
              delivered.push({ id: winner.id, recipient_id: recipientId, type: input.type, ...b, group_count: count });
            }
          }
        }
      } catch (err) {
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
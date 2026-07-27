import { getDb } from "../db";
import { newId } from "../ids";
import { log } from "../log";
import { sendAlertEmail } from "./email";
import { sendSlack } from "./slack";

/** Notification channels: where an alert is delivered. */

export type ChannelType = "slack" | "email";

export interface NotificationChannel {
  id: string;
  orgId: string;
  projectId: string | null;
  type: ChannelType;
  name: string;
  config: { webhookUrl?: string; to?: string };
  isActive: boolean;
  createdAt: string;
}

interface ChannelRow {
  id: string;
  org_id: string;
  project_id: string | null;
  type: ChannelType;
  name: string;
  config_json: string;
  is_active: number;
  created_at: string;
}

function toChannel(row: ChannelRow): NotificationChannel {
  let config: NotificationChannel["config"] = {};
  try {
    const parsed: unknown = JSON.parse(row.config_json);
    if (parsed && typeof parsed === "object") config = parsed as NotificationChannel["config"];
  } catch {
    config = {};
  }

  return {
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    type: row.type,
    name: row.name,
    config,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
  };
}

export function createChannel(input: {
  orgId: string;
  projectId: string | null;
  type: ChannelType;
  name: string;
  config: NotificationChannel["config"];
}): NotificationChannel {
  const id = newId("nch");
  const now = new Date().toISOString();

  getDb()
    .prepare(
      `INSERT INTO notification_channels (id, org_id, project_id, type, name, config_json, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      id,
      input.orgId,
      input.projectId,
      input.type,
      input.name.trim(),
      JSON.stringify(input.config),
      now,
    );

  return { id, ...input, name: input.name.trim(), isActive: true, createdAt: now };
}

export function listChannels(projectId: string): NotificationChannel[] {
  const rows = getDb()
    .prepare(
      `SELECT c.* FROM notification_channels c
         JOIN projects p ON p.id = ?
        WHERE c.project_id = ? OR (c.project_id IS NULL AND c.org_id = p.org_id)
        ORDER BY c.created_at DESC`,
    )
    .all(projectId, projectId) as ChannelRow[];
  return rows.map(toChannel);
}

export function getChannel(id: string): NotificationChannel | null {
  const row = getDb().prepare("SELECT * FROM notification_channels WHERE id = ?").get(id) as
    ChannelRow | undefined;
  return row ? toChannel(row) : null;
}

export function deleteChannel(id: string): boolean {
  return getDb().prepare("DELETE FROM notification_channels WHERE id = ?").run(id).changes > 0;
}

export function setChannelActive(id: string, active: boolean): void {
  getDb()
    .prepare("UPDATE notification_channels SET is_active = ? WHERE id = ?")
    .run(active ? 1 : 0, id);
}

export interface DeliveryResult {
  channelId: string;
  type: ChannelType;
  ok: boolean;
  error?: string;
}

/**
 * Deliver one notification to a set of channels.
 *
 * Every channel is attempted even when an earlier one fails: a broken Slack
 * webhook must not stop the email that was the actual page.
 */
export async function deliver(
  channels: NotificationChannel[],
  notification: {
    title: string;
    severity: "info" | "warning" | "critical";
    lines: string[];
    link?: string;
  },
): Promise<DeliveryResult[]> {
  const active = channels.filter((channel) => channel.isActive);

  return Promise.all(
    active.map(async (channel): Promise<DeliveryResult> => {
      try {
        if (channel.type === "slack") {
          if (!channel.config.webhookUrl) {
            return {
              channelId: channel.id,
              type: channel.type,
              ok: false,
              error: "no webhook URL",
            };
          }
          const result = await sendSlack(channel.config.webhookUrl, notification);
          return { channelId: channel.id, type: channel.type, ...result };
        }

        if (!channel.config.to) {
          return { channelId: channel.id, type: channel.type, ok: false, error: "no recipient" };
        }
        const result = await sendAlertEmail({
          to: channel.config.to,
          title: notification.title,
          severity: notification.severity,
          lines: notification.lines,
          link: notification.link,
        });
        return { channelId: channel.id, type: channel.type, ...result };
      } catch (error) {
        log.warn("notification delivery threw", { channelId: channel.id });
        return {
          channelId: channel.id,
          type: channel.type,
          ok: false,
          error: error instanceof Error ? error.message : "unknown error",
        };
      }
    }),
  );
}

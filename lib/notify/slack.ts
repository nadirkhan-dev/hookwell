import { checkTarget } from "../ssrf";
import { errorMessage, log } from "../log";

/**
 * Slack delivery via an incoming webhook.
 *
 * A plain HTTP POST, so no dependency. The URL is operator-supplied, which makes
 * it an outbound target like any other — it goes through the same SSRF guard as
 * webhook forwarding, or a notification channel would become a way to make the
 * server fetch arbitrary internal addresses.
 */

export interface SlackBlock {
  title: string;
  severity: "info" | "warning" | "critical";
  lines: string[];
  link?: string;
}

const EMOJI = { info: "🔵", warning: "🟠", critical: "🔴" } as const;

export async function sendSlack(
  webhookUrl: string,
  block: SlackBlock,
): Promise<{ ok: boolean; error?: string }> {
  const allowed = await checkTarget(webhookUrl);
  if (!allowed.ok) return { ok: false, error: allowed.reason ?? "target not allowed" };

  const text = [
    `${EMOJI[block.severity]} *${block.title}*`,
    ...block.lines.map((line) => `• ${line}`),
    block.link ? `<${block.link}|Open in Hookwell>` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });

    await response.body?.cancel().catch(() => undefined);

    if (!response.ok) {
      return { ok: false, error: `Slack answered ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    log.warn("slack delivery failed", { error: errorMessage(error) });
    return { ok: false, error: errorMessage(error) };
  }
}

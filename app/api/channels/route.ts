import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { errorJson, json } from "@/lib/http";
import { createChannel, listChannels } from "@/lib/notify/channels";
import { resolveProjectContext } from "@/lib/project-context";
import { checkTarget } from "@/lib/ssrf";
import { createChannelSchema } from "@/lib/validation";

/** Notification channels: Slack webhooks and email recipients. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("channels.list", async () => {
    const context = await resolveProjectContext(
      request.nextUrl.searchParams.get("projectId"),
      "alert:read",
      request,
    );

    // Webhook URLs are credentials — anyone holding one can post into the
    // channel — so they are never sent back to the browser.
    return json({
      channels: listChannels(context.projectId).map(({ config, ...channel }) => ({
        ...channel,
        target: config.to ?? redactUrl(config.webhookUrl),
      })),
    });
  });
}

function redactUrl(url?: string): string | null {
  if (!url) return null;
  try {
    return `${new URL(url).host}/…`;
  } catch {
    return "…";
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("channels.create", async () => {
    const body = createChannelSchema.parse(await readJson(request));
    const context = await resolveProjectContext(body.projectId ?? null, "alert:write", request);

    // A Slack webhook is an operator-supplied outbound target, so it passes the
    // same SSRF guard as webhook forwarding.
    if (body.type === "slack") {
      const allowed = await checkTarget(body.webhookUrl);
      if (!allowed.ok) return errorJson("target_not_allowed", 400, { message: allowed.reason });
    }

    const channel = createChannel({
      orgId: context.orgId,
      projectId: body.scope === "organization" ? null : context.projectId,
      type: body.type,
      name: body.name,
      config: body.type === "slack" ? { webhookUrl: body.webhookUrl } : { to: body.to },
    });

    const { config: _config, ...safe } = channel;
    return json({ channel: safe }, { status: 201 });
  });
}

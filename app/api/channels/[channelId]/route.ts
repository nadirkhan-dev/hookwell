import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { errorJson } from "@/lib/http";
import { deleteChannel, getChannel } from "@/lib/notify/channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ channelId: string }> },
): Promise<Response> {
  return handle("channels.delete", async () => {
    const { channelId } = await params;
    const channel = getChannel(channelId);
    if (!channel) return errorJson("channel_not_found", 404);

    await requireOrgPermission(channel.orgId, "alert:write", request);
    deleteChannel(channelId);
    return new Response(null, { status: 204 });
  });
}

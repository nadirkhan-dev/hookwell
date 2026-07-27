import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { errorJson, json } from "@/lib/http";
import { replayRequest } from "@/lib/replay";
import { checkTarget } from "@/lib/ssrf";
import { replaySchema } from "@/lib/validation";

/** Replay a captured request against a target of the caller's choosing (FR-F1). */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.replay", async () => {
    const { id } = await params;
    const { targetUrl } = replaySchema.parse(await readJson(request));

    const allowed = await checkTarget(targetUrl);
    if (!allowed.ok) return errorJson("target_not_allowed", 400, { message: allowed.reason });

    // A 200 here means "the replay attempt completed" — `ok: false` still
    // carries useful information (the target refused the connection, timed
    // out, and so on), so it is a result rather than an API error.
    const result = await replayRequest(id, targetUrl);
    return json(result);
  });
}

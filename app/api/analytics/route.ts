import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { isWindow, report, type Window } from "@/lib/analytics";
import { json } from "@/lib/http";
import { resolveProjectContext } from "@/lib/project-context";

/** Analytics for a project over a time window. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("analytics.report", async () => {
    const context = await resolveProjectContext(
      request.nextUrl.searchParams.get("projectId"),
      "analytics:read",
      request,
    );

    const requested = request.nextUrl.searchParams.get("window");
    const window: Window = isWindow(requested) ? requested : "24h";

    return json(report(context.projectId, window));
  });
}

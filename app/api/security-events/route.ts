import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { listSecurityEvents } from "@/lib/security-events";

/** The security audit trail. Restricted to those who can manage the team. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("security-events.list", async () => {
    const orgId = request.nextUrl.searchParams.get("orgId");
    if (!orgId) {
      return errorJson("org_required", 400, { message: "Say which organisation with ?orgId=…" });
    }

    await requireOrgPermission(orgId, "member:write", request);
    const limit = Number(request.nextUrl.searchParams.get("limit") ?? 50);

    return json({
      events: listSecurityEvents({ orgId, limit: Number.isFinite(limit) ? limit : 50 }),
    });
  });
}

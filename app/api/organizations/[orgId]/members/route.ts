import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { json } from "@/lib/http";
import { listMembers } from "@/lib/tenancy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<Response> {
  return handle("members.list", async () => {
    const { orgId } = await params;
    await requireOrgPermission(orgId, "member:read", request);
    return json({ members: listMembers(orgId) });
  });
}

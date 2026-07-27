import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { errorJson } from "@/lib/http";
import { revokeInvitation } from "@/lib/tenancy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; inviteId: string }> },
): Promise<Response> {
  return handle("invitations.revoke", async () => {
    const { orgId, inviteId } = await params;
    await requireOrgPermission(orgId, "member:write", request);

    return revokeInvitation(orgId, inviteId)
      ? new Response(null, { status: 204 })
      : errorJson("invitation_not_found", 404);
  });
}

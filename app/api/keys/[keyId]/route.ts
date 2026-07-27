import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { getApiKey, revokeApiKey } from "@/lib/apikeys";
import { errorJson, json } from "@/lib/http";
import { recordSecurityEvent } from "@/lib/security-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ keyId: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("keys.get", async () => {
    const { keyId } = await params;
    const key = getApiKey(keyId);
    if (!key) return errorJson("key_not_found", 404);

    // Authorise against the key's own organisation, so a member of some other
    // tenant cannot read it just by knowing the id.
    await requireOrgPermission(key.orgId, "apikey:read", request);
    return json({ key });
  });
}

export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("keys.revoke", async () => {
    const { keyId } = await params;
    const key = getApiKey(keyId);
    if (!key) return errorJson("key_not_found", 404);

    const { userId } = await requireOrgPermission(key.orgId, "apikey:write", request);

    revokeApiKey(keyId);
    recordSecurityEvent({
      type: "apikey.revoked",
      severity: "warning",
      orgId: key.orgId,
      userId,
      detail: { keyId },
    });

    return new Response(null, { status: 204 });
  });
}

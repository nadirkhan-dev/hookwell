import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { recordSecurityEvent } from "@/lib/security-events";
import {
  deleteOrganization,
  getOrganization,
  listMembers,
  listProjects,
  renameOrganization,
} from "@/lib/tenancy";
import { createOrgSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ orgId: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("organizations.get", async () => {
    const { orgId } = await params;
    await requireOrgPermission(orgId, "project:read", request);

    return json({
      organization: getOrganization(orgId),
      projects: listProjects(orgId),
      members: listMembers(orgId),
    });
  });
}

export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("organizations.update", async () => {
    const { orgId } = await params;
    await requireOrgPermission(orgId, "org:write", request);

    const { name } = createOrgSchema.parse(await readJson(request));
    const organization = renameOrganization(orgId, name);
    return organization ? json({ organization }) : errorJson("organization_not_found", 404);
  });
}

export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("organizations.delete", async () => {
    const { orgId } = await params;
    const { userId } = await requireOrgPermission(orgId, "org:delete", request);

    recordSecurityEvent({ type: "organization.deleted", severity: "critical", orgId, userId });
    return deleteOrganization(orgId)
      ? new Response(null, { status: 204 })
      : errorJson("organization_not_found", 404);
  });
}

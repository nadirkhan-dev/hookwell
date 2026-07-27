import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { canAssignRole } from "@/lib/rbac";
import { recordSecurityEvent } from "@/lib/security-events";
import { changeMemberRole, getMembership, removeMember } from "@/lib/tenancy";
import { changeRoleSchema } from "@/lib/validation";

/**
 * Change or remove a member.
 *
 * Two rules do the real work here. An Admin may not create an Owner — otherwise
 * "Admin" and "Owner" are the same role with extra steps. And the last Owner
 * cannot be demoted or removed, because an organisation without one cannot be
 * administered or deleted by anybody, including support.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ orgId: string; userId: string }>;
}

export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("members.change-role", async () => {
    const { orgId, userId: targetId } = await params;
    const { role: actorRole, userId: actorId } = await requireOrgPermission(
      orgId,
      "member:write",
      request,
    );

    const { role } = changeRoleSchema.parse(await readJson(request));

    if (!canAssignRole(actorRole, role)) {
      return errorJson("forbidden", 403, {
        message: `A ${actorRole} cannot grant the ${role} role.`,
      });
    }

    const target = getMembership(orgId, targetId);
    if (!target) return errorJson("member_not_found", 404);

    // Demoting an owner is an owner-only act, whoever is doing it.
    if (target.role === "owner" && actorRole !== "owner") {
      return errorJson("forbidden", 403, { message: "Only an owner can change another owner." });
    }

    const membership = changeMemberRole(orgId, targetId, role);
    recordSecurityEvent({
      type: "member.role_changed",
      severity: "warning",
      orgId,
      userId: actorId,
      detail: { target: targetId, from: target.role, to: role },
    });

    return membership ? json({ membership }) : errorJson("member_not_found", 404);
  });
}

export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("members.remove", async () => {
    const { orgId, userId: targetId } = await params;
    const { role: actorRole, userId: actorId } = await requireOrgPermission(
      orgId,
      "member:write",
      request,
    );

    const target = getMembership(orgId, targetId);
    if (!target) return errorJson("member_not_found", 404);

    if (target.role === "owner" && actorRole !== "owner") {
      return errorJson("forbidden", 403, { message: "Only an owner can remove another owner." });
    }

    removeMember(orgId, targetId);
    recordSecurityEvent({
      type: "member.removed",
      severity: "warning",
      orgId,
      userId: actorId,
      detail: { target: targetId },
    });

    return new Response(null, { status: 204 });
  });
}

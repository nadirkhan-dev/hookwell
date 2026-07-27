import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { env } from "@/lib/env";
import { errorJson, json } from "@/lib/http";
import { sendInvitationEmail } from "@/lib/notify/email";
import { canAssignRole } from "@/lib/rbac";
import {
  createInvitation,
  getMembership,
  getOrganization,
  getUser,
  getUserByEmail,
  listInvitations,
} from "@/lib/tenancy";
import { inviteSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ orgId: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("invitations.list", async () => {
    const { orgId } = await params;
    await requireOrgPermission(orgId, "member:read", request);
    return json({ invitations: listInvitations(orgId) });
  });
}

export async function POST(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("invitations.create", async () => {
    const { orgId } = await params;
    const { role: actorRole, userId } = await requireOrgPermission(orgId, "member:write", request);
    const body = inviteSchema.parse(await readJson(request));

    if (!canAssignRole(actorRole, body.role)) {
      return errorJson("forbidden", 403, {
        message: `A ${actorRole} cannot invite someone as ${body.role}.`,
      });
    }

    const existingUser = getUserByEmail(body.email);
    if (existingUser && getMembership(orgId, existingUser.id)) {
      return errorJson("already_a_member", 409, {
        message: "That person is already in this organisation.",
      });
    }

    const { invitation, token } = createInvitation({
      orgId,
      email: body.email,
      role: body.role,
      invitedBy: userId,
    });

    const base = env.APP_URL ?? request.nextUrl.origin;
    const link = `${base}/signup?invite=${encodeURIComponent(token)}`;

    await sendInvitationEmail({
      to: body.email,
      organizationName: getOrganization(orgId)?.name ?? "a Hookwell workspace",
      inviterName: getUser(userId)?.name ?? "A colleague",
      role: body.role,
      link,
    });

    // The link is returned so it can be shared by hand — a self-hosted instance
    // often has no SMTP, and an invitation nobody can deliver is useless.
    return json({ invitation, link }, { status: 201 });
  });
}

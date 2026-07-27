import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { loginUser } from "@/lib/authz";
import { env } from "@/lib/env";
import { clientIp, errorJson, json } from "@/lib/http";
import { hashPassword, validatePasswordStrength } from "@/lib/password";
import { loginLimiter } from "@/lib/ratelimit";
import { recordSecurityEvent } from "@/lib/security-events";
import {
  addMember,
  countUsers,
  createOrganization,
  createProject,
  createUser,
  findInvitationByToken,
  markInvitationAccepted,
} from "@/lib/tenancy";
import { signupSchema } from "@/lib/validation";

/**
 * Registration.
 *
 * Open sign-up is off by default: a self-hosted Hookwell should not double as a
 * public registration form. Three things still get through — the very first
 * account on an empty instance, anyone holding a valid invitation, and
 * everybody when `ALLOW_SIGNUP=true` (the hosted configuration).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return handle("auth.signup", async () => {
    const ip = clientIp(request) ?? "unknown";
    if (!loginLimiter().check(`signup:${ip}`).allowed) {
      return errorJson("rate_limited", 429);
    }

    const body = signupSchema.parse(await readJson(request));
    const inviteToken = request.nextUrl.searchParams.get("invite");
    const invitation = inviteToken ? findInvitationByToken(inviteToken) : null;
    const isFirstUser = countUsers() === 0;

    if (!env.ALLOW_SIGNUP && !isFirstUser && !invitation) {
      return errorJson("signup_disabled", 403, {
        message: "This instance is invitation-only. Ask an administrator for an invite.",
      });
    }

    // An invitation is addressed to one person; accepting it as somebody else
    // would be a way to join an organisation you were never invited to.
    if (invitation && invitation.email !== body.email.trim().toLowerCase()) {
      return errorJson("invite_email_mismatch", 400, {
        message: "This invitation was sent to a different email address.",
      });
    }

    const strength = validatePasswordStrength(body.password);
    if (!strength.ok) return errorJson("weak_password", 400, { message: strength.reason });

    const user = createUser({
      email: body.email,
      name: body.name,
      passwordHash: await hashPassword(body.password),
    });

    if (invitation) {
      addMember(invitation.orgId, user.id, invitation.role);
      markInvitationAccepted(invitation.id);
    } else {
      // Everyone who is not joining an existing team gets their own workspace,
      // so there is never an account with nowhere to put an endpoint.
      const org = createOrganization(
        body.organizationName?.trim() || `${body.name}'s workspace`,
        user.id,
      );
      createProject(org.id, "Default");
    }

    await loginUser(user.id);
    recordSecurityEvent({
      type: "user.registered",
      severity: "info",
      userId: user.id,
      ip,
      detail: { viaInvitation: Boolean(invitation) },
    });

    return json({ user }, { status: 201 });
  });
}

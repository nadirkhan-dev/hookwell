import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireUser } from "@/lib/authz";
import { clientIp, errorJson } from "@/lib/http";
import { hashPassword, validatePasswordStrength, verifyPassword } from "@/lib/password";
import { recordSecurityEvent } from "@/lib/security-events";
import { getPasswordHash, setPasswordHash } from "@/lib/tenancy";
import { changePasswordSchema } from "@/lib/validation";

/**
 * Change your own password.
 *
 * The current password is required whenever one is set. Skipping that check would
 * turn any borrowed session — an unlocked laptop — into permanent account
 * takeover. A bootstrap account that has never had a password is the one
 * exception, because there is nothing to confirm.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return handle("me.change-password", async () => {
    const { userId } = await requireUser(request);
    const body = changePasswordSchema.parse(await readJson(request));
    const existing = getPasswordHash(userId);

    if (existing) {
      if (!body.currentPassword) {
        return errorJson("current_password_required", 400, {
          message: "Enter your current password to change it.",
        });
      }
      if (!(await verifyPassword(body.currentPassword, existing))) {
        recordSecurityEvent({
          type: "password.change_failed",
          severity: "warning",
          userId,
          ip: clientIp(request),
        });
        return errorJson("invalid_credentials", 401, {
          message: "That is not your current password.",
        });
      }
    }

    const strength = validatePasswordStrength(body.newPassword);
    if (!strength.ok) return errorJson("weak_password", 400, { message: strength.reason });

    setPasswordHash(userId, await hashPassword(body.newPassword));
    recordSecurityEvent({
      type: "password.changed",
      severity: "info",
      userId,
      ip: clientIp(request),
    });

    return new Response(null, { status: 204 });
  });
}

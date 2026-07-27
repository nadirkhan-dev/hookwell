import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { loginUser } from "@/lib/authz";
import { clientIp, errorJson } from "@/lib/http";
import { hashPassword, validatePasswordStrength } from "@/lib/password";
import { loginLimiter } from "@/lib/ratelimit";
import { recordSecurityEvent } from "@/lib/security-events";
import { consumePasswordReset, setPasswordHash } from "@/lib/tenancy";
import { resetPasswordSchema } from "@/lib/validation";

/** Complete a password reset with a single-use token. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return handle("auth.reset-password", async () => {
    const ip = clientIp(request) ?? "unknown";
    if (!loginLimiter().check(`reset:${ip}`).allowed) {
      return errorJson("rate_limited", 429);
    }

    const body = resetPasswordSchema.parse(await readJson(request));

    const strength = validatePasswordStrength(body.password);
    if (!strength.ok) return errorJson("weak_password", 400, { message: strength.reason });

    // Consuming first means a token cannot be reused even if hashing throws.
    const userId = consumePasswordReset(body.token);
    if (!userId) {
      recordSecurityEvent({ type: "password.reset_failed", severity: "warning", ip });
      return errorJson("invalid_token", 400, {
        message: "That reset link has expired or has already been used.",
      });
    }

    setPasswordHash(userId, await hashPassword(body.password));
    recordSecurityEvent({ type: "password.reset_completed", severity: "info", userId, ip });

    await loginUser(userId);
    return new Response(null, { status: 204 });
  });
}

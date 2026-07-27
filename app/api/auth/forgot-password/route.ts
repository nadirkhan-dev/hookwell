import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { env } from "@/lib/env";
import { clientIp, errorJson } from "@/lib/http";
import { log } from "@/lib/log";
import { sendPasswordResetEmail } from "@/lib/notify/email";
import { loginLimiter } from "@/lib/ratelimit";
import { recordSecurityEvent } from "@/lib/security-events";
import { createPasswordReset, getUserByEmail } from "@/lib/tenancy";
import { forgotPasswordSchema } from "@/lib/validation";

/**
 * Begin a password reset.
 *
 * Always answers 204, whether or not the address is registered. Any difference —
 * in status, body, or timing — turns this endpoint into a way to enumerate who
 * has an account.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return handle("auth.forgot-password", async () => {
    const ip = clientIp(request) ?? "unknown";
    if (!loginLimiter().check(`forgot:${ip}`).allowed) {
      return errorJson("rate_limited", 429);
    }

    const { email } = forgotPasswordSchema.parse(await readJson(request));
    const user = getUserByEmail(email);

    if (user?.isActive) {
      const { token } = createPasswordReset(user.id);
      const base = env.APP_URL ?? request.nextUrl.origin;
      const link = `${base}/reset-password?token=${encodeURIComponent(token)}`;

      await sendPasswordResetEmail({ to: user.email, name: user.name, link });
      recordSecurityEvent({
        type: "password.reset_requested",
        severity: "info",
        userId: user.id,
        ip,
      });
    } else {
      log.info("password reset requested for an unknown address", { ip });
    }

    return new Response(null, { status: 204 });
  });
}

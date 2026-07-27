import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { ensureBootstrapUser, isValidAdminToken, loginUser } from "@/lib/authz";
import { env, isProduction, isWeakAdminToken } from "@/lib/env";
import { clientIp, errorJson } from "@/lib/http";
import { log } from "@/lib/log";
import { verifyPassword } from "@/lib/password";
import { loginLimiter } from "@/lib/ratelimit";
import { recordSecurityEvent } from "@/lib/security-events";
import { getPasswordHash, getUserByEmail } from "@/lib/tenancy";
import { loginSchema } from "@/lib/validation";

/**
 * Sign in.
 *
 * Accepts either an email and password, or the legacy `ADMIN_TOKEN` on its own.
 * Keeping the token path is what lets an existing self-hosted installation
 * upgrade without anybody having to create an account first
 * (docs/SAAS-DESIGN.md §1).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  return handle("auth.login", async () => {
    const ip = clientIp(request) ?? "unknown";

    if (!loginLimiter().check(ip).allowed) {
      recordSecurityEvent({ type: "login.rate_limited", severity: "warning", ip });
      log.warn("login rate limited", { ip });
      return errorJson("rate_limited", 429);
    }

    const credentials = loginSchema.parse(await readJson(request));

    /* Legacy single-admin token. */
    if (credentials.token !== undefined) {
      if (isProduction && isWeakAdminToken(env.ADMIN_TOKEN)) {
        log.error("login blocked: ADMIN_TOKEN is unset or too weak for production");
        return errorJson("server_misconfigured", 500);
      }

      if (!isValidAdminToken(credentials.token)) {
        recordSecurityEvent({
          type: "login.failed",
          severity: "warning",
          ip,
          detail: { method: "token" },
        });
        log.warn("login rejected", { ip, method: "token" });
        return errorJson("invalid_credentials", 401);
      }

      // Creates the account, organisation, and project on a fresh install.
      const userId = ensureBootstrapUser();
      await loginUser(userId);
      recordSecurityEvent({
        type: "login.succeeded",
        severity: "info",
        userId,
        ip,
        detail: { method: "token" },
      });
      return new Response(null, { status: 204 });
    }

    /* Email and password. */
    const user = getUserByEmail(credentials.email);
    const hash = user ? getPasswordHash(user.id) : null;

    // Verify against a decoy hash when the account does not exist, so the
    // response time does not reveal which addresses are registered.
    const ok = await verifyPassword(
      credentials.password,
      hash ?? "scrypt$16384$8$1$64$ZGVjb3lzYWx0ZGVjb3k$ZGVjb3k",
    );

    if (!user || !user.isActive || !ok) {
      recordSecurityEvent({
        type: "login.failed",
        severity: "warning",
        ip,
        userId: user?.id ?? null,
        detail: { method: "password" },
      });
      log.warn("login rejected", { ip, method: "password" });
      return errorJson("invalid_credentials", 401);
    }

    await loginUser(user.id);
    recordSecurityEvent({
      type: "login.succeeded",
      severity: "info",
      userId: user.id,
      ip,
      detail: { method: "password" },
    });
    return new Response(null, { status: 204 });
  });
}

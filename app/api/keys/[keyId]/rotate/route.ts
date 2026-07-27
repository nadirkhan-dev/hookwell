import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission } from "@/lib/authz";
import { DEFAULT_ROTATION_GRACE_HOURS, getApiKey, rotateApiKey } from "@/lib/apikeys";
import { errorJson, json } from "@/lib/http";
import { recordSecurityEvent } from "@/lib/security-events";
import { rotateKeySchema } from "@/lib/validation";

/**
 * Rotate a key.
 *
 * Mints a successor and puts the old key on a countdown rather than killing it
 * outright. Instant revocation makes rotation an outage, which is exactly why
 * people put it off.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ keyId: string }> },
): Promise<Response> {
  return handle("keys.rotate", async () => {
    const { keyId } = await params;
    const existing = getApiKey(keyId);
    if (!existing) return errorJson("key_not_found", 404);

    const { userId } = await requireOrgPermission(existing.orgId, "apikey:write", request);

    const body = rotateKeySchema.parse(await readJson(request).catch(() => ({})));
    const graceHours = body.graceHours ?? DEFAULT_ROTATION_GRACE_HOURS;

    const rotated = rotateApiKey(keyId, graceHours);
    if (!rotated) return errorJson("key_not_found", 404);

    recordSecurityEvent({
      type: "apikey.rotated",
      severity: "warning",
      orgId: existing.orgId,
      userId,
      detail: { from: keyId, to: rotated.apiKey.id, graceHours },
    });

    return json({
      key: rotated.apiKey,
      plaintext: rotated.plaintext,
      notice: "Copy this key now — it cannot be shown again.",
      previousKeyExpiresAt: rotated.previousExpiresAt,
      message:
        graceHours > 0
          ? `The old key keeps working for ${graceHours}h so you can roll it out without downtime.`
          : "The old key stops working immediately.",
    });
  });
}

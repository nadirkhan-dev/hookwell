import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission, requireProjectPermission } from "@/lib/authz";
import { createApiKey, listApiKeys, narrowScopesToRole } from "@/lib/apikeys";
import { errorJson, json } from "@/lib/http";
import { recordSecurityEvent } from "@/lib/security-events";
import { createKeySchema } from "@/lib/validation";

/**
 * API keys.
 *
 * The plaintext key is returned once, here, and never again — only its hash is
 * stored. Requested scopes are intersected with the creator's own permissions, so
 * a Developer cannot mint a key that outranks them.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("keys.list", async () => {
    const orgId = request.nextUrl.searchParams.get("orgId");
    if (!orgId)
      return errorJson("org_required", 400, { message: "Say which organisation with ?orgId=…" });

    await requireOrgPermission(orgId, "apikey:read", request);
    const projectId = request.nextUrl.searchParams.get("projectId");

    return json({ keys: listApiKeys(orgId, projectId ?? undefined) });
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("keys.create", async () => {
    const body = createKeySchema.parse(await readJson(request));

    // A project-scoped key is authorised against that project; an org-wide key
    // needs organisation-level authority.
    const context = body.projectId
      ? await requireProjectPermission(body.projectId, "apikey:write", request)
      : await requireOrgPermission(
          request.nextUrl.searchParams.get("orgId") ?? "",
          "apikey:write",
          request,
        );

    const orgId =
      "orgId" in context ? context.orgId : (request.nextUrl.searchParams.get("orgId") ?? "");
    const role = context.role;
    const userId = context.userId;
    if (!userId) return errorJson("unauthorized", 401);

    const scopes = narrowScopesToRole(body.scopes, role);
    if (scopes.length === 0) {
      return errorJson("no_scopes", 400, {
        message: `Your role (${role}) cannot grant any of the requested scopes.`,
      });
    }

    const { apiKey, plaintext } = createApiKey({
      orgId,
      projectId: body.projectId ?? null,
      name: body.name,
      scopes,
      createdBy: userId,
      expiresAt: body.expiresAt ?? null,
    });

    recordSecurityEvent({
      type: "apikey.created",
      severity: "warning",
      orgId,
      userId,
      detail: { keyId: apiKey.id, scopes, projectId: body.projectId ?? null },
    });

    return json(
      {
        key: apiKey,
        plaintext,
        notice: "Copy this key now — it cannot be shown again.",
        granted: scopes,
        dropped: body.scopes.filter((scope) => !scopes.includes(scope)),
      },
      { status: 201 },
    );
  });
}

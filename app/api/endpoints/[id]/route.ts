import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { errorJson, json } from "@/lib/http";
import { deleteEndpoint, getEndpointStats, updateEndpoint } from "@/lib/repo";
import { checkTarget } from "@/lib/ssrf";
import { updateEndpointSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: Context): Promise<Response> {
  return handle("endpoints.get", async () => {
    const endpoint = getEndpointStats((await params).id);
    return endpoint ? json({ endpoint }) : errorJson("endpoint_not_found", 404);
  });
}

/** Rename an endpoint and/or set where its traffic is forwarded (FR-E2). */
export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("endpoints.update", async () => {
    const { id } = await params;
    const patch = updateEndpointSchema.parse(await readJson(request));

    // Validate the forward target before storing it, so a blocked URL is
    // reported while the operator is looking at the form — not silently later.
    if (patch.forwardUrl) {
      const allowed = await checkTarget(patch.forwardUrl);
      if (!allowed.ok) {
        return errorJson("target_not_allowed", 400, { message: allowed.reason });
      }
    }

    const endpoint = updateEndpoint(id, patch);
    return endpoint ? json({ endpoint }) : errorJson("endpoint_not_found", 404);
  });
}

/** Delete an endpoint; its captured requests cascade away (FR-E3). */
export async function DELETE(_request: NextRequest, { params }: Context): Promise<Response> {
  return handle("endpoints.delete", async () => {
    const deleted = deleteEndpoint((await params).id);
    return deleted ? new Response(null, { status: 204 }) : errorJson("endpoint_not_found", 404);
  });
}

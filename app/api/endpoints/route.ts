import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { json } from "@/lib/http";
import { resolveProjectContext } from "@/lib/project-context";
import { createEndpoint, listEndpoints } from "@/lib/repo";
import { createEndpointSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Endpoints, scoped to a project.
 *
 * `projectId` may be omitted when the caller has exactly one project, which keeps
 * Hookwell 1.0 API calls working unchanged (lib/project-context.ts).
 */
export async function GET(request: NextRequest): Promise<Response> {
  return handle("endpoints.list", async () => {
    const context = await resolveProjectContext(
      request.nextUrl.searchParams.get("projectId"),
      "endpoint:read",
      request,
    );
    return json({ endpoints: listEndpoints(context.projectId), projectId: context.projectId });
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("endpoints.create", async () => {
    const body = createEndpointSchema.parse(await readJson(request));
    const context = await resolveProjectContext(body.projectId ?? null, "endpoint:write", request);
    return json({ endpoint: createEndpoint(context.projectId, body.name) }, { status: 201 });
  });
}

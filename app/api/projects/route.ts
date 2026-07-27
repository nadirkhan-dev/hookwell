import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireOrgPermission, requireUser } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { listAccessibleProjects } from "@/lib/project-context";
import { createProject } from "@/lib/tenancy";
import { createProjectSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every project the caller can reach, across all their organisations. */
export async function GET(request: NextRequest): Promise<Response> {
  return handle("projects.list", async () => {
    const { userId } = await requireUser(request);
    return json({ projects: listAccessibleProjects(userId) });
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("projects.create", async () => {
    const orgId = request.nextUrl.searchParams.get("orgId");
    if (!orgId) {
      return errorJson("org_required", 400, { message: "Say which organisation with ?orgId=…" });
    }

    await requireOrgPermission(orgId, "project:write", request);
    const { name } = createProjectSchema.parse(await readJson(request));

    return json({ project: createProject(orgId, name) }, { status: 201 });
  });
}

import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireProjectPermission } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { listEndpoints } from "@/lib/repo";
import { recordSecurityEvent } from "@/lib/security-events";
import { deleteProject, getProject, renameProject } from "@/lib/tenancy";
import { createProjectSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ projectId: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("projects.get", async () => {
    const { projectId } = await params;
    const context = await requireProjectPermission(projectId, "project:read", request);

    return json({
      project: getProject(projectId),
      endpoints: listEndpoints(projectId),
      role: context.role,
    });
  });
}

export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("projects.update", async () => {
    const { projectId } = await params;
    await requireProjectPermission(projectId, "project:write", request);

    const { name } = createProjectSchema.parse(await readJson(request));
    const project = renameProject(projectId, name);
    return project ? json({ project }) : errorJson("project_not_found", 404);
  });
}

export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("projects.delete", async () => {
    const { projectId } = await params;
    const context = await requireProjectPermission(projectId, "project:delete", request);

    // Deleting a project takes its endpoints and every captured request with it.
    recordSecurityEvent({
      type: "project.deleted",
      severity: "warning",
      orgId: context.orgId,
      userId: context.userId,
      detail: { projectId },
    });

    return deleteProject(projectId)
      ? new Response(null, { status: 204 })
      : errorJson("project_not_found", 404);
  });
}

import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireUser } from "@/lib/authz";
import { json } from "@/lib/http";
import { createOrganization, createProject, listOrganizationsForUser } from "@/lib/tenancy";
import { createOrgSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("organizations.list", async () => {
    const { userId } = await requireUser(request);
    return json({ organizations: listOrganizationsForUser(userId) });
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("organizations.create", async () => {
    const { userId } = await requireUser(request);
    const { name } = createOrgSchema.parse(await readJson(request));

    const organization = createOrganization(name, userId);
    // A workspace with no project has nowhere to put an endpoint, so the first
    // one comes for free.
    const project = createProject(organization.id, "Default");

    return json({ organization, project }, { status: 201 });
  });
}

import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { requireUser } from "@/lib/authz";
import { json } from "@/lib/http";
import { listAccessibleProjects } from "@/lib/project-context";
import { getUser, listOrganizationsForUser, updateUserProfile } from "@/lib/tenancy";
import { profileSchema } from "@/lib/validation";

/** The signed-in user's profile, organisations, and projects. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("me.get", async () => {
    const { userId } = await requireUser(request);
    return json({
      user: getUser(userId),
      organizations: listOrganizationsForUser(userId),
      projects: listAccessibleProjects(userId),
    });
  });
}

export async function PATCH(request: NextRequest): Promise<Response> {
  return handle("me.update", async () => {
    const { userId } = await requireUser(request);
    const patch = profileSchema.parse(await readJson(request));
    return json({ user: updateUserProfile(userId, patch) });
  });
}

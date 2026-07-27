import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ApiKeysView } from "@/components/SettingsViews";
import { listApiKeys } from "@/lib/apikeys";
import { requireUser } from "@/lib/authz";
import { soleProjectFor } from "@/lib/project-context";
import { can } from "@/lib/rbac";
import { getProject, listOrganizationsForUser } from "@/lib/tenancy";

export const metadata: Metadata = { title: "API keys" };
export const dynamic = "force-dynamic";

export default async function KeysPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { userId } = await requireUser();
  const { projectId: requested } = await searchParams;

  const projectId = requested ?? soleProjectFor(userId);
  if (!projectId) redirect("/projects");

  const project = getProject(projectId);
  if (!project) redirect("/projects");

  const membership = listOrganizationsForUser(userId).find((org) => org.id === project.orgId);
  if (!membership) redirect("/projects");

  return (
    <div className="h-full overflow-auto">
      <ApiKeysView
        orgId={project.orgId}
        projectId={projectId}
        keys={listApiKeys(project.orgId, projectId)}
        canWrite={can(membership.role, "apikey:write")}
      />
    </div>
  );
}

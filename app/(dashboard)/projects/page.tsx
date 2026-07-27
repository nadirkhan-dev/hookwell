import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ProjectsView } from "@/components/SettingsViews";
import { requireUser } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { listOrganizationsForUser, listProjects } from "@/lib/tenancy";

export const metadata: Metadata = { title: "Projects" };
export const dynamic = "force-dynamic";

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ orgId?: string }>;
}) {
  const { userId } = await requireUser();
  const { orgId: requested } = await searchParams;

  const organizations = listOrganizationsForUser(userId);
  if (organizations.length === 0) redirect("/onboarding");

  const organization = organizations.find((org) => org.id === requested) ?? organizations[0]!;

  return (
    <div className="h-full overflow-auto">
      <ProjectsView
        projects={listProjects(organization.id)}
        orgId={organization.id}
        canWrite={can(organization.role, "project:write")}
      />
    </div>
  );
}

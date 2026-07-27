import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { EndpointList } from "@/components/EndpointList";
import { requireUser } from "@/lib/authz";
import { listAccessibleProjects, soleProjectFor } from "@/lib/project-context";
import { listEndpoints } from "@/lib/repo";

export const metadata: Metadata = { title: "Endpoints" };
export const dynamic = "force-dynamic";

/**
 * Server component: reads the repository directly rather than calling its own
 * HTTP API (docs/DECISIONS.md D1).
 */
export default async function EndpointsPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { userId } = await requireUser();
  const { projectId: requested } = await searchParams;

  const projects = listAccessibleProjects(userId);
  const projectId = requested ?? soleProjectFor(userId);

  // With no project there is nothing to show; with several, the person picks one.
  if (!projectId) redirect(projects.length === 0 ? "/onboarding" : "/projects");

  return (
    <div className="h-full overflow-auto">
      <EndpointList
        endpoints={listEndpoints(projectId)}
        projectId={projectId}
        projects={projects.map(({ id, name }) => ({ id, name }))}
      />
    </div>
  );
}

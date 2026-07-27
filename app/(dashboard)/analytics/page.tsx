import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AnalyticsDashboard } from "@/components/AnalyticsDashboard";
import { requireUser } from "@/lib/authz";
import { listAccessibleProjects, soleProjectFor } from "@/lib/project-context";

export const metadata: Metadata = { title: "Analytics" };
export const dynamic = "force-dynamic";

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { userId } = await requireUser();
  const { projectId: requested } = await searchParams;
  const projectId = requested ?? soleProjectFor(userId);

  if (!projectId) {
    redirect(listAccessibleProjects(userId).length === 0 ? "/onboarding" : "/projects");
  }

  return (
    <div className="h-full overflow-auto">
      <AnalyticsDashboard projectId={projectId} />
    </div>
  );
}

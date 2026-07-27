import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertsView } from "@/components/SettingsViews";
import { listAlertEvents, listRules } from "@/lib/alerts";
import { requireUser } from "@/lib/authz";
import { listChannels } from "@/lib/notify/channels";
import { soleProjectFor } from "@/lib/project-context";
import { can } from "@/lib/rbac";
import { getProject, listOrganizationsForUser } from "@/lib/tenancy";

export const metadata: Metadata = { title: "Alerts" };
export const dynamic = "force-dynamic";

export default async function AlertsPage({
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
      <AlertsView
        projectId={projectId}
        rules={listRules(projectId)}
        // Webhook URLs are credentials, so only a redacted host reaches the browser.
        channels={listChannels(projectId).map((channel) => ({
          id: channel.id,
          name: channel.name,
          type: channel.type,
          target: channel.config.to ?? redact(channel.config.webhookUrl),
        }))}
        events={listAlertEvents(projectId, 20)}
        canWrite={can(membership.role, "alert:write")}
      />
    </div>
  );
}

function redact(url?: string): string | null {
  if (!url) return null;
  try {
    return `${new URL(url).host}/…`;
  } catch {
    return "…";
  }
}

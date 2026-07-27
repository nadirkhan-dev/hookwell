import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TeamView } from "@/components/SettingsViews";
import { requireUser } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { listInvitations, listMembers, listOrganizationsForUser } from "@/lib/tenancy";

export const metadata: Metadata = { title: "Team" };
export const dynamic = "force-dynamic";

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ orgId?: string }>;
}) {
  const { userId } = await requireUser();
  const { orgId: requested } = await searchParams;

  const organizations = listOrganizationsForUser(userId);
  if (organizations.length === 0) redirect("/onboarding");

  const organization = organizations.find((org) => org.id === requested) ?? organizations[0]!;
  const canManage = can(organization.role, "member:write");

  return (
    <div className="h-full overflow-auto">
      <TeamView
        orgId={organization.id}
        members={listMembers(organization.id)}
        invitations={canManage ? listInvitations(organization.id) : []}
        currentUserId={userId}
        canManage={canManage}
        isOwner={organization.role === "owner"}
      />
    </div>
  );
}

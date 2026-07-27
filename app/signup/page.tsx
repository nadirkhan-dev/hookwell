import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/AuthShell";
import { SignupForm } from "@/components/SignupForm";
import { findInvitationByToken, getOrganization } from "@/lib/tenancy";

export const metadata: Metadata = { title: "Create an account" };
export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string }>;
}) {
  const { invite } = await searchParams;
  const invitation = invite ? findInvitationByToken(invite) : null;
  const organization = invitation ? getOrganization(invitation.orgId) : null;

  return (
    <AuthShell
      title="Create an account"
      subtitle={
        invitation && organization
          ? `You have been invited to ${organization.name} as a ${invitation.role}.`
          : "Set up your workspace and start capturing webhooks."
      }
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="text-strong underline-offset-2 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <SignupForm inviteToken={invitation ? invite : undefined} invitedEmail={invitation?.email} />
    </AuthShell>
  );
}

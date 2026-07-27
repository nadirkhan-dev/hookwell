import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/AuthShell";
import { ResetPasswordForm } from "@/components/PasswordResetForms";

export const metadata: Metadata = { title: "Choose a new password" };
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  if (!token) {
    return (
      <AuthShell
        title="Choose a new password"
        subtitle="This link is missing its token."
        footer={
          <Link href="/forgot-password" className="text-strong underline-offset-2 hover:underline">
            Request a new link
          </Link>
        }
      >
        <p className="text-sm text-muted">
          Open the link from your email directly, without editing the address.
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="This link works once.">
      <ResetPasswordForm token={token} />
    </AuthShell>
  );
}

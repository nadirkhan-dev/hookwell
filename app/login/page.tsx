import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/AuthShell";
import { LoginForm } from "@/components/LoginForm";
import { needsFirstRunSetup } from "@/lib/authz";
import { env } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  // Only same-origin paths are honoured — an absolute URL here would be an
  // open-redirect handed straight to a phishing page.
  const destination = next && next.startsWith("/") && !next.startsWith("//") ? next : "/endpoints";

  const firstRun = needsFirstRunSetup();

  return (
    <AuthShell
      title="Sign in"
      subtitle={
        firstRun
          ? "Nobody has signed up yet. Create the first account, or sign in with your admin token."
          : "Sign in to see what your endpoints captured."
      }
      footer={
        <div className="flex flex-col gap-1">
          {(firstRun || env.ALLOW_SIGNUP) && (
            <span>
              Need an account?{" "}
              <Link href="/signup" className="text-strong underline-offset-2 hover:underline">
                Create one
              </Link>
            </span>
          )}
          <Link
            href="/forgot-password"
            className="text-muted underline-offset-2 hover:text-strong hover:underline"
          >
            Forgot your password?
          </Link>
        </div>
      }
    >
      <LoginForm next={destination} />
    </AuthShell>
  );
}

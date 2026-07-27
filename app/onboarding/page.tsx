import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OnboardingForm } from "@/components/OnboardingForm";
import { requireUser } from "@/lib/authz";
import { listAccessibleProjects } from "@/lib/project-context";

export const metadata: Metadata = { title: "Set up your workspace" };
export const dynamic = "force-dynamic";

/** Reached only when an account somehow has no project to work in. */
export default async function OnboardingPage() {
  const { userId } = await requireUser();
  if (listAccessibleProjects(userId).length > 0) redirect("/endpoints");

  return (
    <main id="main" className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border border-line surface-panel p-6">
        <h1 className="text-lg font-medium text-strong">Create your first workspace</h1>
        <p className="mt-1 mb-4 text-sm text-muted">
          Endpoints live inside projects, and projects live inside a workspace.
        </p>
        <OnboardingForm />
      </div>
    </main>
  );
}

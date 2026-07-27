import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ProfileView } from "@/components/SettingsViews";
import { requireUser } from "@/lib/authz";
import { getUser } from "@/lib/tenancy";

export const metadata: Metadata = { title: "Your profile" };
export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const { userId } = await requireUser();
  const user = getUser(userId);
  if (!user) redirect("/login");

  return (
    <div className="h-full overflow-auto">
      <ProfileView user={user} />
    </div>
  );
}

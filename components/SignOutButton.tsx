"use client";

import { useRouter } from "next/navigation";

export function SignOutButton() {
  const router = useRouter();

  return (
    <button
      type="button"
      onClick={async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        router.replace("/login");
        router.refresh();
      }}
      className="rounded-md px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:text-strong"
    >
      Sign out
    </button>
  );
}

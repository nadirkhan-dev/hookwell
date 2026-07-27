import Link from "next/link";
import { SignOutButton } from "@/components/SignOutButton";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Wordmark } from "@/components/Wordmark";

/**
 * Dashboard chrome. Authentication is enforced in middleware.ts, so every page
 * inside this group can assume a valid session.
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-line surface-panel px-4 py-2.5">
        <Link href="/endpoints" className="rounded-md">
          <Wordmark />
        </Link>
        <nav aria-label="Sections" className="flex items-center gap-1">
          {(
            [
              { href: "/endpoints", label: "Endpoints" },
              { href: "/analytics", label: "Analytics" },
              { href: "/projects", label: "Projects" },
              { href: "/settings/team", label: "Team" },
              { href: "/settings/keys", label: "Keys" },
              { href: "/settings/alerts", label: "Alerts" },
            ] as const
          ).map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className="rounded-md px-2 py-1 text-xs text-muted transition-colors hover:surface-raised hover:text-strong"
            >
              {label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <a
            href="https://github.com/hookwell/hookwell"
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-md px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:text-strong"
          >
            Docs
          </a>
          <Link
            href="/settings/profile"
            className="rounded-md px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:text-strong"
          >
            Profile
          </Link>
          <SignOutButton />
          <ThemeToggle />
        </div>
      </header>
      <main id="main" className="min-h-0 flex-1 overflow-hidden">
        {children}
      </main>
    </div>
  );
}

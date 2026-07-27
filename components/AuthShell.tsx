import Link from "next/link";
import { ThemeToggle } from "./ThemeToggle";
import { Wordmark } from "./Wordmark";

/** Shared frame for the signed-out pages: sign in, sign up, password reset. */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-2 text-center">
          <Link href="/login">
            <Wordmark />
          </Link>
          <h1 className="sr-only">{title}</h1>
          <p className="text-sm text-muted">{subtitle}</p>
        </div>

        <div className="rounded-lg border border-line surface-panel p-6">{children}</div>

        {footer && <div className="mt-5 text-center text-sm text-muted">{footer}</div>}

        <p className="mt-6 text-center font-mono text-[11px] text-muted">
          Self-hosted · your payloads never leave this machine
        </p>
      </div>
    </main>
  );
}

/**
 * Runs once when the server process starts (both `next dev` and `next start`).
 *
 * This is where configuration is enforced: a production instance with a default
 * admin token should fail at boot, loudly, rather than quietly accepting
 * traffic — but it must not block `next build`, which has no runtime secrets.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { assertProductionSecrets } = await import("./lib/env");
  assertProductionSecrets();
}

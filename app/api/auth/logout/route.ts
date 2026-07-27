import { handle } from "@/lib/api";
import { endSession } from "@/lib/authz";

/** Clear the session cookie (FR-A5). */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  return handle("auth.logout", async () => {
    await endSession();
    return new Response(null, { status: 204 });
  });
}

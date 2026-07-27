import { handleCapture } from "../route";

/**
 * Sub-path capture: `ANY /h/{slug}/anything/you/like`.
 *
 * Many senders append their own routing segments (`/h/abc/orders/created`).
 * Capturing those verbatim means the recorded path matches what the sender
 * actually requested, which matters when replaying against a real router.
 *
 * The route config below is declared literally rather than re-exported: Next
 * reads these fields statically and cannot follow them through a re-export.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handleCapture;
export const POST = handleCapture;
export const PUT = handleCapture;
export const PATCH = handleCapture;
export const DELETE = handleCapture;
export const HEAD = handleCapture;
export const OPTIONS = handleCapture;

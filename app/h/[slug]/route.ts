import { captureRequest } from "@/lib/capture";
import { errorJson, json } from "@/lib/http";

/**
 * Capture endpoint: `ANY /h/{slug}` (FR-C1 … FR-C7).
 *
 * Unauthenticated by design — this is the URL you hand to Stripe, GitHub, or a
 * colleague's curl. CORS is fully permissive so browser-based senders work.
 * Runs on Node because the capture pipeline writes to SQLite.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
  "access-control-allow-headers": "*",
  "access-control-max-age": "86400",
};

interface RouteContext {
  params: Promise<{ slug: string; rest?: string[] }>;
}

export async function handleCapture(request: Request, context: RouteContext): Promise<Response> {
  const { slug, rest } = await context.params;
  const subPath = rest?.length ? `/${rest.map(encodeURIComponent).join("/")}` : "";

  const outcome = await captureRequest({ slug, request, subPath });

  switch (outcome.status) {
    case "unknown_endpoint":
      return errorJson("unknown_endpoint", 404, {
        message: "No endpoint with that capture URL. Check the slug in your dashboard.",
      });

    case "rate_limited":
      return json(
        { error: "rate_limited", retryAfter: outcome.retryAfterSeconds },
        {
          status: 429,
          headers: { ...CORS_HEADERS, "retry-after": String(outcome.retryAfterSeconds) },
        },
      );

    case "too_large":
      return json(
        {
          ok: false,
          id: outcome.request.id,
          error: "body_too_large",
          message: "Request recorded, but the body exceeded the capture size limit.",
        },
        {
          status: 413,
          headers: { ...CORS_HEADERS, "x-hookwell-request-id": outcome.request.id },
        },
      );

    case "captured": {
      const headers = { ...CORS_HEADERS, "x-hookwell-request-id": outcome.request.id };

      // A HEAD response must not carry a body; senders that probe with HEAD
      // still get their request recorded.
      if (request.method === "HEAD") return new Response(null, { status: 204, headers });

      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

      return json({ ok: true, id: outcome.request.id }, { status: 200, headers });
    }
  }
}

export const GET = handleCapture;
export const POST = handleCapture;
export const PUT = handleCapture;
export const PATCH = handleCapture;
export const DELETE = handleCapture;
export const HEAD = handleCapture;
export const OPTIONS = handleCapture;

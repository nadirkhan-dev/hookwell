import type { NextRequest } from "next/server";
import { subscribe, type HookwellEvent } from "@/lib/events";
import { errorJson } from "@/lib/http";
import { log } from "@/lib/log";
import { getEndpoint } from "@/lib/repo";

/**
 * Live feed over Server-Sent Events (FR-R1).
 *
 * SSE rather than WebSockets because the traffic is strictly server→client,
 * it rides plain HTTP through any proxy, and `EventSource` reconnects on its
 * own (docs/DECISIONS.md D7).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 25_000;

interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  const { id } = await params;
  if (!getEndpoint(id)) return errorJson("endpoint_not_found", 404);

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // The client vanished between the liveness check and this write.
          cleanup();
        }
      };

      const unsubscribe = subscribe(id, (event: HookwellEvent) => {
        send(`event: ${event.type}\ndata: ${JSON.stringify(eventPayload(event))}\n\n`);
      });

      // Comment-only heartbeats keep intermediaries from idling the connection
      // out, and surface a dead socket as a write error.
      const heartbeat = setInterval(() => send(": hb\n\n"), HEARTBEAT_MS);

      function cleanup() {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed by the runtime — nothing left to release.
        }
        log.debug("sse closed", { endpointId: id });
      }

      request.signal.addEventListener("abort", cleanup);
      send(`event: ready\ndata: ${JSON.stringify({ endpointId: id })}\n\n`);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // Tell nginx not to buffer, which would otherwise defeat streaming.
      "x-accel-buffering": "no",
    },
  });
}

function eventPayload(event: HookwellEvent): unknown {
  switch (event.type) {
    case "request.new":
    case "request.updated":
      return event.request;
    case "request.deleted":
      return { id: event.id };
    case "endpoint.cleared":
      return {};
  }
}

import { EventEmitter } from "node:events";
import type { RequestSummary } from "./types";

/**
 * Process-wide event bus powering the live feed (FR-R1).
 *
 * Held on `globalThis` so that hot reloads in development and independently
 * evaluated route-handler module graphs publish to, and subscribe from, the
 * same emitter instance.
 */

export type HookwellEvent =
  | { type: "request.new"; endpointId: string; request: RequestSummary }
  | { type: "request.updated"; endpointId: string; request: RequestSummary }
  | { type: "request.deleted"; endpointId: string; id: string }
  | { type: "endpoint.cleared"; endpointId: string };

type Listener = (event: HookwellEvent) => void;

const CHANNEL = "hookwell";

const globalRef = globalThis as typeof globalThis & { __hookwellBus?: EventEmitter };

function bus(): EventEmitter {
  if (!globalRef.__hookwellBus) {
    const emitter = new EventEmitter();
    // Each open dashboard tab adds a listener; the default cap of 10 would
    // print spurious leak warnings on a normally-used instance.
    emitter.setMaxListeners(0);
    globalRef.__hookwellBus = emitter;
  }
  return globalRef.__hookwellBus;
}

export function publish(event: HookwellEvent): void {
  bus().emit(CHANNEL, event);
}

/** Subscribe to events for a single endpoint. Returns an unsubscribe function. */
export function subscribe(endpointId: string, listener: Listener): () => void {
  const wrapped: Listener = (event) => {
    if (event.endpointId === endpointId) listener(event);
  };
  bus().on(CHANNEL, wrapped);
  return () => {
    bus().off(CHANNEL, wrapped);
  };
}

export function listenerCount(): number {
  return bus().listenerCount(CHANNEL);
}

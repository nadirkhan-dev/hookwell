/**
 * Background task tracking.
 *
 * Webhook senders time out and retry aggressively, so the capture ACK must not
 * wait on the operator's forward target (docs/DECISIONS.md D8). Work scheduled
 * here runs after the response is returned. Tracking the promises lets tests —
 * and a future graceful-shutdown hook — wait for quiescence deterministically.
 */

import { errorMessage, log } from "./log";

const pending = new Set<Promise<void>>();

export function schedule(task: () => Promise<void>): void {
  const promise = (async () => {
    try {
      await task();
    } catch (error) {
      log.error("background task failed", { error: errorMessage(error) });
    }
  })();

  pending.add(promise);
  void promise.finally(() => pending.delete(promise));
}

/** Resolves once every scheduled task (including ones they spawn) has settled. */
export async function waitForBackgroundTasks(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}

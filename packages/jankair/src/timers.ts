/**
 * Cancellable timer registry — the same primitive mock-sms uses for its
 * webhook delivery timers (packages/mock-sms/src/webhooks.ts), kept
 * package-local because the two services cancel timers for different
 * reasons and neither should depend on the other.
 *
 * Here it backs the chaos `latency`/`stall` sleeps: `/api/admin/reset`
 * must be able to settle an in-flight 8s stall, otherwise a reset landing
 * mid-stall would leave the request (and the harness) hanging.
 */
export class TimerRegistry {
  private readonly handles = new Set<NodeJS.Timeout>();
  private readonly onCancel = new Map<NodeJS.Timeout, () => void>();

  schedule(fn: () => void, ms: number): NodeJS.Timeout {
    const handle = setTimeout(() => {
      this.handles.delete(handle);
      this.onCancel.delete(handle);
      fn();
    }, ms);
    this.handles.add(handle);
    return handle;
  }

  /** Resolves `true` once `ms` elapses, or `false` immediately if
   * `cancelAll()` fires first. */
  sleep(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const handle = this.schedule(() => resolve(true), ms);
      this.onCancel.set(handle, () => resolve(false));
    });
  }

  cancelAll(): void {
    for (const handle of this.handles) {
      clearTimeout(handle);
      this.onCancel.get(handle)?.();
    }
    this.handles.clear();
    this.onCancel.clear();
  }
}

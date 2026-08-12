/**
 * Minimal fetch wrappers shared by both admin clients. Every non-2xx is
 * an exception carrying the response body: a harness that silently
 * swallowed a failed `/admin/reset` would leak state between scenarios
 * and produce quietly wrong grades.
 */

export class ServiceError extends Error {
  constructor(
    readonly service: string,
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${service} ${method} ${url} -> ${status}: ${body.slice(0, 400)}`);
    this.name = "ServiceError";
  }
}

async function request(
  service: string,
  method: string,
  url: string,
  body?: unknown,
): Promise<Response> {
  const response = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    throw new ServiceError(service, method, url, response.status, await response.text());
  }
  return response;
}

export async function getJson<T>(service: string, url: string): Promise<T> {
  return (await request(service, "GET", url)).json() as Promise<T>;
}

export async function postJson<T>(service: string, url: string, body?: unknown): Promise<T> {
  return (await request(service, "POST", url, body)).json() as Promise<T>;
}

/** POST whose success shape is 204 No Content (chaos install, reset). */
export async function postNoContent(service: string, url: string, body?: unknown): Promise<void> {
  await request(service, "POST", url, body);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls `GET <url>` until it answers 2xx or `timeoutMs` elapses. */
export async function waitForHealthz(
  service: string,
  url: string,
  timeoutMs: number,
  intervalMs = 250,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt made";
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `status ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (Date.now() >= deadline) {
      throw new Error(`${service} not healthy at ${url} after ${timeoutMs}ms: ${lastError}`);
    }
    await sleep(intervalMs);
  }
}

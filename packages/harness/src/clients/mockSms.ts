import { getJson, postJson, postNoContent, waitForHealthz } from "./http.js";

/** One entry of a service's JSONL event log (docs/contracts.md). */
export interface ServiceEvent {
  seq: number;
  ts: string;
  type: string;
  data: Record<string, unknown>;
}

export interface InjectInboundInput {
  from: string;
  body: string;
  to?: string;
}

/** mock-sms chaos program as sent over the wire — `seed` included. */
export interface MockSmsChaosProgram {
  seed: number;
  rules: unknown[];
}

/**
 * Client for mock-sms's `/admin/*` API (docs/contracts.md). The harness
 * never touches the Twilio-shaped Messages API — that surface belongs to
 * the agent under test; the harness only injects user messages and reads
 * the event log back.
 */
export class MockSmsClient {
  constructor(private readonly baseUrl: string) {}

  get url(): string {
    return this.baseUrl;
  }

  async waitUntilHealthy(timeoutMs = 30_000): Promise<void> {
    await waitForHealthz("mock-sms", `${this.baseUrl}/healthz`, timeoutMs);
  }

  async reset(): Promise<void> {
    await postNoContent("mock-sms", `${this.baseUrl}/admin/reset`);
  }

  async installChaos(program: MockSmsChaosProgram): Promise<void> {
    await postNoContent("mock-sms", `${this.baseUrl}/admin/chaos`, program);
  }

  async setWebhook(url: string): Promise<void> {
    await postNoContent("mock-sms", `${this.baseUrl}/admin/webhook`, { url });
  }

  async injectInbound(input: InjectInboundInput): Promise<{ messageSid: string }> {
    return postJson("mock-sms", `${this.baseUrl}/admin/inject-inbound`, input);
  }

  async eventsSince(seq: number): Promise<ServiceEvent[]> {
    const body = await getJson<{ events: ServiceEvent[] }>(
      "mock-sms",
      `${this.baseUrl}/admin/events?since=${seq}`,
    );
    return body.events;
  }
}

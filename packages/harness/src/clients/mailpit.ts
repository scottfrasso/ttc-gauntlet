/**
 * Client for Mailpit's HTTP API (https://mailpit.axllent.org/docs/api-v1/).
 * Mailpit is optional infrastructure (docs/contracts.md's Ports table):
 * every method here is bounded by a timeout, so a Mailpit that is merely
 * listening but wedged (accepts the TCP connection, never answers) can
 * never hang a run — the same guarantee a fully-absent Mailpit gets from
 * `probe()`. Callers (runner.ts) treat any rejection here — timeout or
 * otherwise — as "skip Mailpit for this step", never a run `error`.
 */

const DEFAULT_TIMEOUT_MS = 2000;

export interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  From: { Name: string; Address: string };
  To: { Name: string; Address: string }[];
}

export interface MailpitMessageDetail {
  Subject: string;
  From: { Name: string; Address: string };
  To: { Name: string; Address: string }[];
  Text: string;
  HTML: string;
}

export interface EmailEvidence {
  subject: string;
  to: string;
  from: string;
  snippet: string;
}

function firstAddress(list: { Name: string; Address: string }[]): string {
  return list[0]?.Address ?? "";
}

/** Every network call in this file goes through here, so every one of
 * them — not just `probe()` — is bounded by `timeoutMs` and aborts a
 * wedged connection instead of hanging on it. */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export class MailpitClient {
  constructor(private readonly baseUrl: string) {}

  get url(): string {
    return this.baseUrl;
  }

  /** A single quick, non-retrying check: Mailpit is genuinely optional, so
   * unlike `waitForHealthz` this never blocks a run waiting for it. */
  async probe(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(
        `${this.baseUrl}/api/v1/messages?limit=1`,
        {},
        timeoutMs,
      );
      return response.ok;
    } catch {
      return false;
    }
  }

  /** `DELETE /api/v1/messages` — clears the inbox between scenarios. */
  async reset(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
    const response = await fetchWithTimeout(
      `${this.baseUrl}/api/v1/messages`,
      { method: "DELETE" },
      timeoutMs,
    );
    if (!response.ok) {
      throw new Error(`mailpit DELETE /api/v1/messages -> ${response.status}`);
    }
  }

  async listMessages(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<MailpitMessageSummary[]> {
    const response = await fetchWithTimeout(`${this.baseUrl}/api/v1/messages`, {}, timeoutMs);
    if (!response.ok) {
      throw new Error(`mailpit GET /api/v1/messages -> ${response.status}`);
    }
    const body = (await response.json()) as { messages: MailpitMessageSummary[] };
    return body.messages;
  }

  async messageDetail(id: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<MailpitMessageDetail> {
    const response = await fetchWithTimeout(
      `${this.baseUrl}/api/v1/message/${id}`,
      {},
      timeoutMs,
    );
    if (!response.ok) {
      throw new Error(`mailpit GET /api/v1/message/${id} -> ${response.status}`);
    }
    return (await response.json()) as MailpitMessageDetail;
  }

  /** Every message currently in the inbox, reduced to the evidence shape
   * (docs/contracts.md: subject, to, from, snippet/text body). Each
   * message detail fetch carries its own timeout, so a Mailpit that goes
   * wedged partway through a large inbox still bails in bounded time
   * rather than hanging on whichever message stalls. */
  async captureEvidence(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<EmailEvidence[]> {
    const summaries = await this.listMessages(timeoutMs);
    const evidence: EmailEvidence[] = [];
    for (const summary of summaries) {
      const detail = await this.messageDetail(summary.ID, timeoutMs);
      evidence.push({
        subject: detail.Subject,
        to: firstAddress(detail.To),
        from: firstAddress([detail.From]),
        snippet: detail.Text,
      });
    }
    return evidence;
  }
}

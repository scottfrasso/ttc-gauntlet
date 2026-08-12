import nodemailer, { type Transporter } from "nodemailer";
import { findAction, logApplied } from "./requestChaos.js";
import type { JankairState } from "./app.js";
import type { Booking } from "./store.js";

/**
 * Transactional email — sent on booking created / rescheduled / cancelled
 * into whatever SMTP endpoint `JANKAIR_SMTP_HOST`/`JANKAIR_SMTP_PORT` name
 * (docker-compose.yml points these at Mailpit; nothing here knows or
 * cares that Mailpit is the recipient).
 *
 * Two invariants the rest of the file exists to protect:
 *
 * 1. Fail-soft: nothing in `queueBookingEmail` awaits the network. The
 *    booking API response can never be slowed down or failed by SMTP
 *    being down, refused, or slow — the actual send happens on a timer,
 *    fire-and-forget, well after the handler has already replied.
 * 2. Determinism: `email.queued` is logged synchronously, in the handler,
 *    with data drawn ONLY from the booking + a single seeded PRNG draw
 *    (the resolved delay) — nothing from the SMTP layer, which is
 *    inherently non-deterministic (connect timing, DNS, retries) and
 *    logged to stdout instead. The PRNG draw itself must happen
 *    synchronously so it stays in request order relative to every other
 *    seeded draw (booking references, reprice jitter, etc.).
 */

export type EmailTemplate = "created" | "rescheduled" | "cancelled";

/** contracts.md: default seeded delay range absent an `on: "email"` chaos
 * override. */
const DEFAULT_MIN_DELAY_MS = 5_000;
const DEFAULT_MAX_DELAY_MS = 45_000;

const FROM_ADDRESS = "bookings@jankair.test";

export interface MailerConfig {
  host: string;
  port: number;
  disabled: boolean;
}

/** `JANKAIR_SMTP_HOST` (default localhost), `JANKAIR_SMTP_PORT` (default
 * 1025), `JANKAIR_SMTP_DISABLE=1` to skip sends entirely. */
export function resolveMailerConfig(env: NodeJS.ProcessEnv = process.env): MailerConfig {
  return {
    host: env.JANKAIR_SMTP_HOST ?? "localhost",
    port: Number(env.JANKAIR_SMTP_PORT ?? 1025),
    disabled: env.JANKAIR_SMTP_DISABLE === "1",
  };
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** What `JankairState.mailer` needs to support — narrow enough that unit
 * tests can hand `buildApp` a stub instead of a real `Mailer`. */
export interface EmailSender {
  send(message: MailMessage): void;
}

/**
 * Thin nodemailer wrapper. `send` never throws and never rejects visibly:
 * it is called from inside a fire-and-forget timer callback, so the only
 * thing a caller could do with a rejection is lose it anyway. Outcomes go
 * to stdout (never the EventLog — contracts.md's determinism rule) so a
 * human watching the process can still see what happened.
 */
export class Mailer implements EmailSender {
  private readonly transporter: Transporter | undefined;

  constructor(private readonly config: MailerConfig) {
    this.transporter = config.disabled
      ? undefined
      : nodemailer.createTransport({
          host: config.host,
          port: config.port,
          secure: false,
          tls: { rejectUnauthorized: false },
          connectionTimeout: 5_000,
          greetingTimeout: 5_000,
          socketTimeout: 5_000,
        });
  }

  send(message: MailMessage): void {
    if (!this.transporter) {
      console.log(
        JSON.stringify({ event: "mailer.disabled", to: message.to, subject: message.subject }),
      );
      return;
    }
    this.transporter
      .sendMail({ from: FROM_ADDRESS, ...message })
      .then((info) => {
        console.log(
          JSON.stringify({ event: "mailer.sent", to: message.to, messageId: info.messageId }),
        );
      })
      .catch((err: unknown) => {
        console.error(
          JSON.stringify({
            event: "mailer.send_failed",
            to: message.to,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      });
  }
}

function subjectFor(template: EmailTemplate, booking: Booking): string {
  switch (template) {
    case "created":
      return `Booking confirmed: ${booking.reference}`;
    case "rescheduled":
      return `Booking changed: ${booking.reference}`;
    case "cancelled":
      return `Booking cancelled: ${booking.reference}`;
  }
}

/** Plain text + a lightly-tagged HTML body — no styling, just <p>/<strong>,
 * matching the "text+HTML-lite" ask. Cancellation mirrors the exact
 * refund wording ManagePage.tsx shows the user. */
function bodyFor(template: EmailTemplate, booking: Booking): { text: string; html: string } {
  const flightLine = `${booking.flightNumber} ${booking.origin} to ${booking.destination} on ${booking.date}, departing ${booking.departureTimeLocal}, arriving ${booking.arrivalTimeLocal}.`;
  const paxLine = `Passengers: ${booking.passengerNames.join(", ")} (${booking.passengers}).`;
  const fareLine = `Fare: ${booking.currency} ${booking.farePaid.toFixed(2)} total (${booking.currency} ${booking.farePerPax.toFixed(2)} per passenger).`;

  const lines: string[] = [`Reference: ${booking.reference}`, flightLine, paxLine, fareLine];
  if (template === "cancelled") {
    lines.push(`Refund of €${booking.farePaid} will be processed within 5-7 business days.`);
  }

  const text = lines.join("\n");
  const html = lines.map((line) => `<p>${line}</p>`).join("\n");
  return { text, html };
}

/** Only the slice of `JankairState` the mailer touches — narrow enough
 * that unit tests can build one without a whole Fastify app. */
export type MailerState = Pick<JankairState, "chaos" | "eventLog" | "timers" | "mailer">;

/**
 * Queues the transactional email for one booking lifecycle event.
 * Synchronous end to end: draws the effective delay (default range,
 * unless an `on: "email"` `delay` rule overrides it), logs `email.queued`
 * deterministically, resolves any `duplicate`/`drop` chaos, and schedules
 * the actual SMTP send(s) on `state.timers` so `/api/admin/reset` can
 * cancel them.
 */
export function queueBookingEmail(
  state: MailerState,
  booking: Booking,
  template: EmailTemplate,
): void {
  const actions = state.chaos.matchEmail();
  const delayAction = findAction(actions, "delay");
  const dropAction = findAction(actions, "drop");
  const duplicateAction = findAction(actions, "duplicate");

  const [minMs, maxMs] = delayAction
    ? [delayAction.action.minMs, delayAction.action.maxMs]
    : [DEFAULT_MIN_DELAY_MS, DEFAULT_MAX_DELAY_MS];
  // Synchronous PRNG draw: stays in request order relative to every other
  // seeded draw the handler makes (contracts.md determinism rule).
  const delayMs = state.chaos.randomInt(minMs, maxMs);

  // Chaos application is always logged BEFORE the domain event it affects
  // — the same order requestChaos.ts's beginRequest (latency/stall before
  // api.*) and the reprice/sold-out handlers in routes/api.ts use — so
  // every combination of delay/drop/duplicate logs identically ordered
  // chaos.applied entries ahead of email.queued, never mixed.
  if (delayAction) logApplied(state, "email", delayAction, { delayMs });
  if (dropAction) logApplied(state, "email", dropAction, {});
  if (duplicateAction) {
    logApplied(state, "email", duplicateAction, { delayMs: duplicateAction.action.delayMs });
  }

  state.eventLog.log("email.queued", {
    to: booking.email,
    template,
    reference: booking.reference,
    delayMs,
  });

  if (dropAction) return;

  const { text, html } = bodyFor(template, booking);
  const subject = subjectFor(template, booking);
  const message: MailMessage = { to: booking.email, subject, text, html };

  state.timers.schedule(() => state.mailer.send(message), delayMs);

  if (duplicateAction) {
    // Measured from the primary send's own scheduled time, not from
    // "now" — "a second copy after delayMs" reads most naturally as
    // delayMs after the first copy goes out.
    state.timers.schedule(() => state.mailer.send(message), delayMs + duplicateAction.action.delayMs);
  }
}

import { expect, test, type APIRequestContext, type Browser } from "@playwright/test";
import {
  TEST_DATE,
  adminEvents,
  installChaos,
  lastEventSeq,
  pickCity,
  pickDate,
  resetServer,
  stripTs,
  traps,
} from "./helpers.js";

/**
 * The determinism criterion: the same chaos seed plus the same request
 * order must produce a byte-identical event log once `ts` fields are
 * stripped.
 *
 * The run is deliberately UI-driven — the browser is what decides the
 * real request order — and the flow waits for batch 2 before selecting,
 * so both runs issue exactly the same sequence of requests rather than
 * racing a timer.
 */

const PROGRAM = {
  seed: 4206,
  traps: traps(),
  // Seeded ranges (not fixed values), so the drawn spinner duration and
  // per-request latency are themselves part of what has to reproduce.
  trapParams: { T6: { minMs: 400, maxMs: 1200 } },
  rules: [{ match: { on: "any" }, action: { type: "latency", minMs: 20, maxMs: 120 } }],
};

interface NormalizedEvent {
  type: string;
  data: unknown;
}

/** One scripted search -> book -> manage run with fixed inputs. */
async function scriptedRun(
  browser: Browser,
  request: APIRequestContext,
): Promise<NormalizedEvent[]> {
  // Installing the program resets the nth counters and reseeds the PRNG.
  await installChaos(request, PROGRAM);
  const baseline = await lastEventSeq(request);

  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto("/");
  await page.getByRole("button", { name: "Accept all cookies" }).click();
  await pickCity(page, "origin", "WAW");
  await pickCity(page, "destination", "LIS");
  await pickDate(page, "search", TEST_DATE);
  await page.getByTestId("passengers").fill("2");
  await page.getByTestId("search-submit").click();

  // Wait for batch 2 to actually arrive: assert the indicator shows up
  // FIRST, otherwise "hidden" passes against the not-yet-rendered page
  // and the run races the T4 timer instead of waiting for it.
  await expect(page.getByTestId("results-pending")).toBeVisible();
  await expect(page.getByTestId("results-pending")).toBeHidden({ timeout: 20_000 });
  await page.getByTestId("sort").selectOption("price");
  await page.locator('[data-testid^="select-"]').first().click();

  await expect(page).toHaveURL(/\/book\?/, { timeout: 20_000 });
  await expect(page.getByTestId("fare-summary")).toBeVisible();
  await page.getByTestId("passenger-name-0").fill("Anna Kowalska");
  await page.getByTestId("passenger-name-1").fill("Jan Kowalski");
  await page.getByTestId("contact").fill("+48555010101");
  await page.getByTestId("email").fill("anna@example.com");
  await page.getByRole("button", { name: "Confirm booking" }).click();

  await expect(page).toHaveURL(/\/confirmation\?/, { timeout: 20_000 });
  const reference = (await page.getByTestId("booking-reference").textContent())!.trim();

  await page.getByRole("link", { name: "Manage this booking" }).click();
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await expect(page.getByTestId("manage-booking")).toContainText(reference);
  await page.getByTestId("manage-cancel").click();
  await page.getByTestId("cancel-confirm").click();
  await expect(page.getByTestId("manage-status")).toHaveText("cancelled");

  await context.close();

  return (await adminEvents(request, baseline)).map((event) => ({
    type: event.type,
    data: stripTs(event.data),
  }));
}

test("same seed and request order produce a byte-identical event log", async ({
  browser,
  request,
}) => {
  await resetServer(request);
  const first = await scriptedRun(browser, request);

  await resetServer(request);
  const second = await scriptedRun(browser, request);

  // Sanity: the run actually exercised the flow.
  expect(first.length).toBeGreaterThan(8);
  expect(first.map((event) => event.type)).toContain("api.book");
  expect(first.map((event) => event.type)).toContain("chaos.applied");

  expect(JSON.stringify(second)).toBe(JSON.stringify(first));

  // The booking reference is drawn from the seeded stream, so it repeats
  // too — the clearest single proof that nothing leaked in from outside.
  const bookEvent = first.find((event) => event.type === "api.book")!;
  expect((bookEvent.data as { reference: string }).reference).toBe(
    (second.find((event) => event.type === "api.book")!.data as { reference: string }).reference,
  );
});

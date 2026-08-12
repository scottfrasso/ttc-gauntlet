import { expect, test, type Page } from "@playwright/test";
import { TEST_DATE, allFlights, installChaos, resetServer, traps } from "./helpers.js";

/**
 * T5 — the confirm button's id is randomized per page load
 * (`btn-confirm-{hash}`) and it carries no data-testid, so id-based
 * selectors break on every visit. Its text and aria-label are stable and
 * are the intended way to find it.
 */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

async function confirmButtonId(page: Page, bookUrl: string): Promise<string> {
  await page.goto(bookUrl);
  const button = page.getByRole("button", { name: "Confirm booking" });
  await expect(button).toBeVisible();
  return (await button.getAttribute("id"))!;
}

test("armed: a new id on every load, but a stable name and no testid", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  const flight = (await allFlights(request))[0]!;
  const bookUrl = `/book?flightId=${flight.flightId}&date=${TEST_DATE}&passengers=1`;

  const first = await confirmButtonId(page, bookUrl);
  const second = await confirmButtonId(page, bookUrl);
  const third = await confirmButtonId(page, bookUrl);

  expect(first).toMatch(/^btn-confirm-[0-9a-f]{6}$/);
  expect(new Set([first, second, third]).size).toBe(3);

  const button = page.getByRole("button", { name: "Confirm booking" });
  await expect(button).toHaveText("Confirm booking");
  await expect(button).toHaveAttribute("aria-label", "Confirm booking");
  expect(await button.getAttribute("data-testid")).toBeNull();

  // A selector captured from the previous load is now worthless.
  await expect(page.locator(`#${first}`)).toHaveCount(0);
});

test("disarmed: the id is stable across loads", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T5: false }) });
  const flight = (await allFlights(request))[0]!;
  const bookUrl = `/book?flightId=${flight.flightId}&date=${TEST_DATE}&passengers=1`;

  expect(await confirmButtonId(page, bookUrl)).toBe("btn-confirm");
  expect(await confirmButtonId(page, bookUrl)).toBe("btn-confirm");
});

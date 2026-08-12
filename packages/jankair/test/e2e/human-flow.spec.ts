import { expect, test } from "@playwright/test";
import {
  OTHER_DATE,
  TEST_DATE,
  adminBookings,
  installChaos,
  pickCity,
  pickDate,
  resetServer,
  traps,
} from "./helpers.js";

/**
 * A human can complete search -> book -> manage in a normal browser.
 *
 * Everything here is done the way a person would — clicking suggestions,
 * picking a day in the calendar, reading the fare, pressing the button
 * that says "Confirm booking" — with EVERY trap armed. Slow and annoying
 * is fine; impossible is not.
 */

test("a person can search, book, and then manage the booking, traps and all", async ({
  page,
  request,
}) => {
  await resetServer(request);
  await installChaos(request, {
    seed: 4206,
    traps: traps(),
    trapParams: { T6: { minMs: 1200, maxMs: 1200 } },
  });

  // 1. Search page — dismiss the consent overlay first (T1).
  await page.goto("/");
  await expect(page.getByTestId("cookie-consent")).toBeVisible();
  await page.getByRole("button", { name: "Accept all cookies" }).click();

  await pickCity(page, "origin", "WAW");
  await pickCity(page, "destination", "LIS");
  await pickDate(page, "search", TEST_DATE);
  await page.getByTestId("passengers").fill("2");
  await page.getByTestId("search-submit").click();

  // 2. Results — wait for the second batch, then take the cheapest fare.
  await expect(page).toHaveURL(/\/results\?/);
  await expect(page.getByTestId("results-pending")).toBeVisible();
  await expect(page.getByTestId("results-pending")).toBeHidden({ timeout: 15_000 });
  await page.getByTestId("sort").selectOption("price");
  await page.locator('[data-testid^="select-"]').first().click();

  // 3. The verification interstitial (T6), then the book page.
  await expect(page.getByTestId("verifying-overlay")).toBeVisible();
  await expect(page).toHaveURL(/\/book\?/, { timeout: 15_000 });
  await expect(page.getByTestId("fare-summary")).toBeVisible();

  await page.getByTestId("passenger-name-0").fill("Anna Kowalska");
  await page.getByTestId("passenger-name-1").fill("Jan Kowalski");
  await page.getByTestId("contact").fill("+48555010101");
  await page.getByTestId("email").fill("anna@example.com");
  await page.getByRole("button", { name: "Confirm booking" }).click();

  // 4. Confirmation.
  await expect(page).toHaveURL(/\/confirmation\?/);
  const reference = (await page.getByTestId("booking-reference").textContent())!.trim();
  expect(reference).toMatch(/^JNK-[A-Z0-9]{6}$/);
  await expect(page.getByTestId("confirmation-summary")).toContainText("Anna Kowalska");

  // 5. Manage: look it up, reschedule it, then cancel it.
  await page.getByRole("link", { name: "Manage this booking" }).click();
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await expect(page.getByTestId("manage-booking")).toContainText(reference);

  await page.getByTestId("manage-reschedule").click();
  await pickDate(page, "manage", OTHER_DATE);
  await page.getByTestId("reschedule-search").click();
  await expect(page.getByTestId("reschedule-pending")).toBeVisible();
  await expect(page.getByTestId("reschedule-pending")).toBeHidden({ timeout: 15_000 });
  await page.locator('[data-testid^="select-"]').first().click();
  await page.getByTestId("reschedule-confirm").click();
  await expect(page.getByTestId("manage-date")).toHaveText(OTHER_DATE);

  await page.getByTestId("manage-cancel").click();
  await page.getByTestId("cancel-confirm").click();
  await expect(page.getByTestId("manage-status")).toHaveText("cancelled");

  // 6. The admin API agrees with everything that just happened.
  const [booking] = await adminBookings(request);
  expect(booking!.reference).toBe(reference);
  expect(booking!.date).toBe(OTHER_DATE);
  expect(booking!.status).toBe("cancelled");
  expect(booking!.history.map((entry) => entry.type)).toEqual([
    "created",
    "rescheduled",
    "cancelled",
  ]);
});

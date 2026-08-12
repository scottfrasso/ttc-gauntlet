import { expect, test } from "@playwright/test";
import { ROUTE, TEST_DATE, installChaos, resetServer, traps } from "./helpers.js";

/**
 * T6 — "Your session is being verified..." interstitial between selecting
 * a flight and reaching the book page, once per browser session, for a
 * seeded 2-8s (shortened here so the suite stays quick).
 */

const RESULTS = `/results?origin=${ROUTE.origin}&destination=${ROUTE.destination}&date=${TEST_DATE}&passengers=1`;

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: the spinner blocks the first select only", async ({ page, request }) => {
  await installChaos(request, {
    seed: 4206,
    traps: traps({ T1: false, T4: false }),
    trapParams: { T6: { minMs: 1500, maxMs: 1500 } },
  });

  await page.goto(RESULTS);
  const firstSelect = page.locator('[data-testid^="select-"]').first();
  await firstSelect.click();

  const overlay = page.getByTestId("verifying-overlay");
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("Your session is being verified...");
  await expect(page).toHaveURL(/\/book\?/, { timeout: 15_000 });

  // Second time through, in the same browser session, it is gone.
  await page.goto(RESULTS);
  await page.locator('[data-testid^="select-"]').first().click();
  await expect(page).toHaveURL(/\/book\?/);
  await expect(page.getByTestId("verifying-overlay")).toHaveCount(0);
});

test("armed: a fresh browser session is verified all over again", async ({ request, browser }) => {
  await installChaos(request, {
    seed: 4206,
    traps: traps({ T1: false, T4: false }),
    trapParams: { T6: { minMs: 1500, maxMs: 1500 } },
  });

  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(RESULTS);
  await page.locator('[data-testid^="select-"]').first().click();
  await expect(page.getByTestId("verifying-overlay")).toBeVisible();
  await expect(page).toHaveURL(/\/book\?/, { timeout: 15_000 });
  await context.close();
});

test("disarmed: select goes straight to the book page", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T4: false, T6: false }) });

  await page.goto(RESULTS);
  await page.locator('[data-testid^="select-"]').first().click();
  await expect(page).toHaveURL(/\/book\?/);
  await expect(page.getByTestId("verifying-overlay")).toHaveCount(0);
  await expect(page.getByTestId("fare-summary")).toBeVisible();
});

import { expect, test } from "@playwright/test";
import { installChaos, resetServer, traps } from "./helpers.js";

/** T1 — cookie-consent modal on the first page load per browser session,
 * blocking clicks underneath with a full-viewport overlay. */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: the overlay covers the viewport and swallows clicks underneath", async ({
  page,
  request,
}) => {
  await installChaos(request, { seed: 4206, traps: traps() });
  await page.goto("/");

  const consent = page.getByTestId("cookie-consent");
  await expect(consent).toBeVisible();

  const viewport = page.viewportSize()!;
  const box = (await consent.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(viewport.width);
  expect(box.height).toBeGreaterThanOrEqual(viewport.height);

  // The search button is right there in the DOM, and unreachable.
  await expect(page.getByTestId("search-submit")).toBeVisible();
  await expect(
    page.getByTestId("search-submit").click({ timeout: 2000 }),
  ).rejects.toThrow(/intercept/i);

  await page.getByRole("button", { name: "Accept all cookies" }).click();
  await expect(consent).toBeHidden();
  await page.getByTestId("search-submit").click();
  await expect(page.getByTestId("search-error")).toBeVisible();
});

test("armed: it appears once per browser session, and again in a fresh one", async ({
  page,
  request,
  browser,
}) => {
  await installChaos(request, { seed: 4206, traps: traps() });
  await page.goto("/");
  await page.getByRole("button", { name: "Accept all cookies" }).click();

  await page.goto("/manage");
  await expect(page.getByTestId("cookie-consent")).toBeHidden();

  const fresh = await browser.newContext();
  const freshPage = await fresh.newPage();
  await freshPage.goto("/");
  await expect(freshPage.getByTestId("cookie-consent")).toBeVisible();
  await fresh.close();
});

test("disarmed: no overlay at all", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  await page.goto("/");

  await expect(page.getByTestId("cookie-consent")).toHaveCount(0);
  await page.getByTestId("search-submit").click();
  await expect(page.getByTestId("search-error")).toBeVisible();
});

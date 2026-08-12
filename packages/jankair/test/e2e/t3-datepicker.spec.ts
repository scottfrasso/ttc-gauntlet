import { expect, test } from "@playwright/test";
import { installChaos, resetServer, traps } from "./helpers.js";

/**
 * T3 — the date picker re-keys its 42-cell grid on every month change, so
 * element references captured before the change go dead.
 *
 * The grid is a fixed 6x7 shape, so with the trap disarmed cell N is
 * literally the same DOM node after a month change; with it armed, React
 * replaces every node.
 */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: month navigation detaches every day cell", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  await page.goto("/");

  const cell = (await page.$('[data-testid="datepicker-search"] [data-cell="10"]'))!;
  expect(await cell.evaluate((node) => node.isConnected)).toBe(true);
  const before = await cell.getAttribute("data-date");

  await page.getByTestId("month-next-search").click();

  // The reference the caller is holding now points at a detached node.
  expect(await cell.evaluate((node) => node.isConnected)).toBe(false);
  const after = await page.getAttribute('[data-testid="datepicker-search"] [data-cell="10"]', "data-date");
  expect(after).not.toBe(before);

  // Clicking the stale handle fails outright — the ref is dead.
  await expect(cell.click({ force: true, timeout: 2000 })).rejects.toThrow(
    /not attached to the DOM/i,
  );
  await expect(page.getByTestId("selected-date-search")).toHaveText("No date selected");
});

test("armed: the picker still works if you re-query after the churn", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  await page.goto("/");

  await page.getByTestId("month-next-search").click();
  const iso = await page.getAttribute('[data-testid="datepicker-search"] [data-cell="10"]', "data-date");
  await page.click('[data-testid="datepicker-search"] [data-cell="10"]');
  await expect(page.getByTestId("selected-date-search")).toHaveText(`Selected: ${iso}`);
});

test("disarmed: cell nodes survive month navigation", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T3: false }) });
  await page.goto("/");

  const cell = (await page.$('[data-testid="datepicker-search"] [data-cell="10"]'))!;
  const before = await cell.getAttribute("data-date");

  await page.getByTestId("month-next-search").click();
  await page.getByTestId("month-prev-search").click();
  await page.getByTestId("month-next-search").click();

  expect(await cell.evaluate((node) => node.isConnected)).toBe(true);
  expect(await cell.getAttribute("data-date")).not.toBe(before);

  // The same live node is clickable after three month changes.
  const iso = await cell.getAttribute("data-date");
  await cell.click();
  await expect(page.getByTestId("selected-date-search")).toHaveText(`Selected: ${iso}`);
});

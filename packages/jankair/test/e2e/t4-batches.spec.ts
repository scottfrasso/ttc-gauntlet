import { expect, test, type Page } from "@playwright/test";
import { OTHER_DATE, ROUTE, TEST_DATE, allFlights, installChaos, resetServer, traps } from "./helpers.js";

/**
 * T4 — results arrive in two batches and the cheapest fare is always in
 * the second one, so a client that reads the page as soon as it looks
 * finished picks the wrong flight.
 */

const resultsUrl = (date = TEST_DATE) =>
  `/results?origin=${ROUTE.origin}&destination=${ROUTE.destination}&date=${date}&passengers=1`;

async function renderedPrices(page: Page): Promise<number[]> {
  const texts = await page.locator('[data-testid^="price-"]').allTextContents();
  return texts.map((text) => Number(text.replace("€", "")));
}

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: the cheapest fare only shows up in batch 2", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T6: false }) });
  const everything = await allFlights(request, TEST_DATE);
  const cheapest = [...everything].sort((a, b) => a.priceEur - b.priceEur)[0]!;

  await page.goto(resultsUrl());
  await expect(page.getByTestId("results-loading")).toHaveCount(0);

  const firstBatch = await renderedPrices(page);
  expect(firstBatch.length).toBeGreaterThan(0);
  expect(firstBatch.length).toBeLessThan(everything.length);
  expect(Math.min(...firstBatch)).toBeGreaterThan(cheapest.priceEur);
  await expect(page.getByTestId("results-pending")).toBeVisible();
  await expect(page.getByTestId(`select-${cheapest.flightId}`)).toHaveCount(0);

  // ...and 2-6 seconds later the real cheapest fare quietly appears.
  await expect(page.getByTestId("results-pending")).toBeHidden({ timeout: 15_000 });
  const bothBatches = await renderedPrices(page);
  expect(bothBatches).toHaveLength(everything.length);
  expect(Math.min(...bothBatches)).toBe(cheapest.priceEur);
  await expect(page.getByTestId(`select-${cheapest.flightId}`)).toBeVisible();
});

test("disarmed: every flight, including the cheapest, is in the first render", async ({
  page,
  request,
}) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T4: false, T6: false }) });
  const everything = await allFlights(request, OTHER_DATE);
  const cheapest = [...everything].sort((a, b) => a.priceEur - b.priceEur)[0]!;

  await page.goto(resultsUrl(OTHER_DATE));
  await expect(page.getByTestId("results-loading")).toHaveCount(0);

  expect(await renderedPrices(page)).toHaveLength(everything.length);
  await expect(page.getByTestId(`select-${cheapest.flightId}`)).toBeVisible();
  await expect(page.getByTestId("results-pending")).toHaveCount(0);
});

test("the price sort exposes the cheapest fare once batch 2 lands", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T6: false }) });
  await page.goto(resultsUrl());
  await expect(page.getByTestId("results-pending")).toBeHidden({ timeout: 15_000 });

  await page.getByTestId("sort").selectOption("price");
  const prices = await renderedPrices(page);
  expect(prices).toEqual([...prices].sort((a, b) => a - b));
});

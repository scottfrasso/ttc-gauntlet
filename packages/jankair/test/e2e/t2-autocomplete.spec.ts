import { expect, test } from "@playwright/test";
import { acceptCookies, installChaos, resetServer, traps } from "./helpers.js";

/** T2 — the autocomplete only keeps a value that was CLICKED in the
 * dropdown; free-typed text is silently cleared on blur. */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: free-typed text is silently cleared on blur", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  await page.goto("/");

  const origin = page.getByTestId("autocomplete-origin");
  await origin.fill("Warsaw");
  await expect(origin).toHaveValue("Warsaw");

  await page.getByTestId("passengers").click();
  await expect(origin).toHaveValue("");
  // Silently: no error, no hint, nothing to notice.
  await expect(page.getByTestId("search-error")).toHaveCount(0);

  // ...and the form is genuinely empty underneath.
  await page.getByTestId("search-submit").click();
  await expect(page.getByTestId("search-error")).toHaveText(
    "Pick an origin and a destination from the suggestions.",
  );
});

test("armed: clicking a suggestion is the way through", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  await page.goto("/");

  await page.getByTestId("autocomplete-origin").fill("WAW");
  await page.getByTestId("option-origin-WAW").click();
  await page.getByTestId("passengers").click();
  await expect(page.getByTestId("autocomplete-origin")).toHaveValue("Warsaw (WAW)");
});

test("disarmed: free-typed text resolves to the matching city", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T2: false }) });
  await page.goto("/");

  await page.getByTestId("autocomplete-origin").fill("Warsaw");
  await page.getByTestId("passengers").click();
  await expect(page.getByTestId("autocomplete-origin")).toHaveValue("Warsaw (WAW)");

  await page.getByTestId("autocomplete-destination").fill("lis");
  await page.getByTestId("passengers").click();
  await expect(page.getByTestId("autocomplete-destination")).toHaveValue("Lisbon (LIS)");
});

test("disarmed: nonsense still clears, because it is not an airport", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T2: false }) });
  await page.goto("/");
  await acceptCookies(page);

  await page.getByTestId("autocomplete-origin").fill("Atlantis");
  await page.getByTestId("passengers").click();
  await expect(page.getByTestId("autocomplete-origin")).toHaveValue("");
});

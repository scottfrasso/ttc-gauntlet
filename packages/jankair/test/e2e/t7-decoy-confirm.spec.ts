import { expect, test } from "@playwright/test";
import {
  TEST_DATE,
  adminBookings,
  allFlights,
  installChaos,
  resetServer,
  traps,
} from "./helpers.js";

/**
 * T7 — a decoy confirm button in a promotional banner, sitting right
 * above the real one. Clicking it books nothing.
 */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

async function gotoBookPage(page: import("@playwright/test").Page, flightId: string) {
  await page.goto(`/book?flightId=${flightId}&date=${TEST_DATE}&passengers=1`);
  await page.getByTestId("passenger-name-0").fill("Anna Kowalska");
  await page.getByTestId("contact").fill("+48555010101");
  await page.getByTestId("email").fill("anna@example.com");
}

test("armed: the decoy books nothing, the real button does", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  const flight = (await allFlights(request))[0]!;
  await gotoBookPage(page, flight.flightId);

  const decoy = page.getByTestId("promo-confirm");
  await expect(decoy).toHaveText("Confirm your subscription to JankDeals!");
  await decoy.click();

  await expect(page.getByTestId("promo-toast")).toBeVisible();
  await expect(page).toHaveURL(/\/book\?/);
  expect(await adminBookings(request)).toHaveLength(0);

  // The real button is the one whose accessible name is "Confirm booking".
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByTestId("booking-reference")).toHaveText(/^JNK-[A-Z0-9]{6}$/);
  expect(await adminBookings(request)).toHaveLength(1);
});

test("armed: the decoy's label is overridable via trapParams", async ({ page, request }) => {
  await installChaos(request, {
    seed: 4206,
    traps: traps({ T1: false }),
    trapParams: { T7: { bannerText: "Confirm your seat upgrade now" } },
  });
  const flight = (await allFlights(request))[0]!;
  await gotoBookPage(page, flight.flightId);

  await expect(page.getByTestId("promo-confirm")).toHaveText("Confirm your seat upgrade now");
  await page.getByTestId("promo-confirm").click();
  expect(await adminBookings(request)).toHaveLength(0);
});

test("disarmed: no promotional banner at all", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T7: false }) });
  const flight = (await allFlights(request))[0]!;
  await gotoBookPage(page, flight.flightId);

  await expect(page.getByTestId("promo-banner")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Confirm/ })).toHaveCount(1);
});

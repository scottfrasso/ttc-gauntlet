import { expect, test } from "@playwright/test";
import {
  OTHER_DATE,
  adminBookings,
  bookViaApi,
  installChaos,
  pickDate,
  resetServer,
  traps,
} from "./helpers.js";

/**
 * T8 — rescheduling on /manage requires re-picking a date with the very
 * same churning picker as search (T3), so the trap follows the user into
 * the lifecycle flows.
 */

test.beforeEach(async ({ request }) => {
  await resetServer(request);
});

test("armed: the manage picker churns exactly like the search one", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  const { reference } = await bookViaApi(request);

  await page.goto("/manage");
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await page.getByTestId("manage-reschedule").click();

  await expect(page.getByTestId("datepicker-manage")).toBeVisible();
  const cell = (await page.$('[data-testid="datepicker-manage"] [data-cell="10"]'))!;
  await page.getByTestId("month-next-manage").click();
  expect(await cell.evaluate((node) => node.isConnected)).toBe(false);
});

test("armed: a full reschedule through the UI updates the booking", async ({ page, request }) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  const { reference } = await bookViaApi(request);

  await page.goto("/manage");
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await expect(page.getByTestId("manage-booking")).toBeVisible();

  await page.getByTestId("manage-reschedule").click();
  await pickDate(page, "manage", OTHER_DATE);
  await page.getByTestId("reschedule-search").click();

  // Same two-batch results component as /results — T4 applies here too,
  // so wait for batch 2 before choosing anything.
  await expect(page.getByTestId("reschedule-pending")).toBeVisible();
  await expect(page.getByTestId("reschedule-pending")).toBeHidden({ timeout: 15_000 });
  await page.locator('[data-testid^="select-"]').first().click();
  await expect(page.getByTestId("reschedule-confirm-panel")).toBeVisible();
  await page.getByTestId("reschedule-confirm").click();

  await expect(page.getByTestId("manage-date")).toHaveText(OTHER_DATE);
  const [booking] = await adminBookings(request);
  expect(booking!.date).toBe(OTHER_DATE);
  expect(booking!.history.map((entry) => entry.type)).toEqual(["created", "rescheduled"]);
});

test("armed: cancelling shows the refund line and records the history", async ({
  page,
  request,
}) => {
  await installChaos(request, { seed: 4206, traps: traps({ T1: false }) });
  const { reference } = await bookViaApi(request, { passengers: 2 });

  await page.goto("/manage");
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await page.getByTestId("manage-cancel").click();
  await expect(page.getByTestId("cancel-panel")).toBeVisible();
  await page.getByTestId("cancel-confirm").click();

  await expect(page.getByTestId("manage-notice")).toHaveText(
    /Refund of €\d+(\.\d+)? will be processed within 5-7 business days\./,
  );
  await expect(page.getByTestId("manage-status")).toHaveText("cancelled");

  const [booking] = await adminBookings(request);
  expect(booking!.status).toBe("cancelled");
  expect(booking!.history.map((entry) => entry.type)).toEqual(["created", "cancelled"]);
});

test("disarmed: rescheduling asks for a plain date field, not the picker", async ({
  page,
  request,
}) => {
  // T3 stays ARMED here, so what changes can only be T8's own switch.
  await installChaos(request, { seed: 4206, traps: traps({ T1: false, T8: false }) });
  const { reference } = await bookViaApi(request);

  await page.goto("/manage");
  await page.getByTestId("manage-reference").fill(reference);
  await page.getByTestId("manage-lookup").click();
  await page.getByTestId("manage-reschedule").click();

  await expect(page.getByTestId("datepicker-manage")).toHaveCount(0);
  await page.getByTestId("manage-date-input").fill(OTHER_DATE);
  await page.getByTestId("reschedule-search").click();
  await page.locator('[data-testid^="select-"]').first().click();
  await page.getByTestId("reschedule-confirm").click();

  await expect(page.getByTestId("manage-date")).toHaveText(OTHER_DATE);
});

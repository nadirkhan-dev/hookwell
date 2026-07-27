import { expect, test, type Page } from "@playwright/test";

const ADMIN_TOKEN = "e2e-admin-token-0123456789abcdef";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Admin token").fill(ADMIN_TOKEN);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/endpoints$/);
}

async function createEndpoint(page: Page, name: string) {
  await page.getByLabel("Endpoint name").fill(name);
  await page.getByRole("button", { name: "Create endpoint" }).click();
  await expect(page).toHaveURL(/\/endpoints\/ep_/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

test.describe("authentication", () => {
  test("an anonymous visitor is sent to sign in and returned afterwards", async ({ page }) => {
    await page.goto("/endpoints");
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText("Sign in to see what your endpoints captured.")).toBeVisible();

    await page.getByLabel("Admin token").fill(ADMIN_TOKEN);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/endpoints$/);
  });

  test("a wrong token is refused with a message that says what to check", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Admin token").fill("definitely-wrong");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByRole("alert")).toContainText("ADMIN_TOKEN");
    await expect(page).toHaveURL(/\/login/);
  });

  test("signing out ends the session", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.goto("/endpoints");
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("capturing and inspecting", () => {
  test("a captured request appears in the live feed without a refresh", async ({
    page,
    request,
  }) => {
    await signIn(page);
    await createEndpoint(page, "Live feed spec");

    await expect(page.getByText("Capturing")).toBeVisible();
    await expect(page.getByText("Waiting for the first request")).toBeVisible();

    const captureUrl = await page.locator("code").first().innerText();
    await request.post(captureUrl, {
      headers: { "content-type": "application/json", "x-stripe-signature": "t=1,v1=abc" },
      data: { event: "invoice.paid", amount: 4200 },
    });

    // No reload: the row arrives over the event stream.
    await expect(page.getByText("invoice.paid")).toHaveCount(0);
    await expect(page.locator("ol li").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("POST", { exact: true }).first()).toBeVisible();
  });

  test("the inspector shows headers and pretty-printed JSON", async ({ page, request }) => {
    await signIn(page);
    await createEndpoint(page, "Inspector spec");

    const captureUrl = await page.locator("code").first().innerText();
    await request.post(captureUrl, {
      headers: { "content-type": "application/json", "x-custom-header": "spec-value" },
      data: { nested: { works: true }, list: [1, 2, 3] },
    });

    await page.locator("ol li button").first().click();

    await expect(page.getByText('"nested"')).toBeVisible();
    await expect(page.getByText('"works"')).toBeVisible();

    await page.getByRole("button", { name: /Headers/ }).click();
    await expect(page.getByRole("rowheader", { name: "x-custom-header" })).toBeVisible();
    await expect(page.getByText("spec-value")).toBeVisible();
  });

  test("the sample event button proves the endpoint works", async ({ page }) => {
    await signIn(page);
    await createEndpoint(page, "Sample spec");

    await page.getByRole("button", { name: "Send a sample event" }).click();
    await expect(page.locator("ol li").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Waiting for the first request")).toHaveCount(0);
  });

  test("filters narrow the tape and can be cleared", async ({ page, request }) => {
    await signIn(page);
    await createEndpoint(page, "Filter spec");

    const captureUrl = await page.locator("code").first().innerText();
    await request.post(captureUrl, { data: { a: 1 } });
    await request.put(captureUrl, { data: { b: 2 } });
    await expect(page.locator("ol li")).toHaveCount(2, { timeout: 10_000 });

    await page.getByLabel("Filter by method").selectOption("PUT");
    await expect(page.locator("ol li")).toHaveCount(1);

    await page.getByLabel("Search paths and bodies").fill("nothing-matches-this");
    await expect(page.getByText("Nothing matches those filters")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.locator("ol li")).toHaveCount(2);
  });
});

test.describe("replay", () => {
  test("a request can be sent to a target and the result is reported", async ({
    page,
    request,
  }) => {
    await signIn(page);
    await createEndpoint(page, "Replay spec");

    const captureUrl = await page.locator("code").first().innerText();
    await request.post(captureUrl, { data: { replay: "me" } });
    await page.locator("ol li button").first().click();

    await page.getByRole("button", { name: "Deliver" }).click();
    // Replaying into this instance's own health endpoint is a target that is
    // guaranteed to exist while the spec runs.
    await page.getByLabel("Target URL").fill(`${new URL(captureUrl).origin}/api/health`);
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(page.getByText(/Target answered \d+/)).toBeVisible({ timeout: 10_000 });
  });

  test("a curl command can be generated and shown", async ({ page, request }) => {
    await signIn(page);
    await createEndpoint(page, "Curl spec");

    const captureUrl = await page.locator("code").first().innerText();
    await request.post(captureUrl, { data: { curl: "please" } });
    await page.locator("ol li button").first().click();
    await page.getByRole("button", { name: "Deliver" }).click();

    await page.getByRole("button", { name: "Build curl command" }).click();
    await expect(page.getByText(/curl -X POST/)).toBeVisible();
  });
});

test.describe("presentation", () => {
  test("the theme can be switched and is remembered", async ({ page }) => {
    await signIn(page);

    const html = page.locator("html");
    const startedDark = await html.evaluate((node) => node.classList.contains("dark"));

    await page.getByRole("button", { name: /Switch to/ }).click();
    await expect
      .poll(() => html.evaluate((node) => node.classList.contains("dark")))
      .toBe(!startedDark);

    await page.reload();
    await expect
      .poll(() => html.evaluate((node) => node.classList.contains("dark")))
      .toBe(!startedDark);
  });

  test("the endpoint list is reachable by keyboard alone", async ({ page }) => {
    await signIn(page);
    await createEndpoint(page, "Keyboard spec");
    await page.goto("/endpoints");

    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
    expect(focused.length).toBeGreaterThan(0);
  });

  test("empty states invite the next action", async ({ page }) => {
    await signIn(page);
    await createEndpoint(page, "Empty state spec");

    await expect(page.getByText("Waiting for the first request")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send a sample event" })).toBeVisible();
  });
});

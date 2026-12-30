import { randomUUID } from "node:crypto";
import { type Browser, expect, test } from "@playwright/test";
import {
  SKIP_REASON, type TestUser, addMember, admin, createBusiness, createUser, hasLocalSupabase, onHand, seedOpeningStock, seedPhase2, signIn,
} from "./support/world";

/**
 * Owner requests of 2026-12-10, through the real screens:
 *  - staff count opening stock item by item on the phone, any kind (cover when someone is off), cost optional,
 *    then send the list; the owner approves it and it becomes stock;
 *  - staff add a product without a selling price;
 *  - the front office adds a photo and measurements to an order, and the production manager sees them on the job.
 */
test.skip(!hasLocalSupabase, SKIP_REASON);

async function newUserPage(browser: Browser) {
  const { baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = test.info().project.use;
  const context = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
  return context.newPage();
}

// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("staff count stock and add order photos; the owner approves; production sees the photos", async ({ page, browser }) => {
  test.setTimeout(600_000);
  let owner: TestUser, office: TestUser, pm: TestUser;
  let business: { id: string; slug: string };
  let orderId = "", jobId = "";
  const yes = (p = page) => p.getByRole("alertdialog").getByRole("button", { name: "Yes, continue" }).click();

  await test.step("set up a business with a product, a recipe and a confirmed made-to-order order", async () => {
    [owner, office, pm] = await Promise.all([
      createUser("own-se", "Ada Owner"), createUser("off-se", "Bisi Office"), createUser("pm-se", "Chidi Production"),
    ]);
    business = await createBusiness(owner, "Stock Entry Atelier");
    await addMember(owner, business.id, office, "front_office");
    await addMember(owner, business.id, pm, "production_manager");
    await seedOpeningStock(owner, business.id); // sets the cutover date
    const p2 = await seedPhase2(owner, business.id);
    const c = owner.client;
    const { data: product } = await c.from("products").insert({ business_id: business.id, name: "Silk kaftan", category: "clothing", base_price_minor: 6000000 }).select("id").single();
    await c.from("product_variants").insert({ business_id: business.id, product_id: product!.id, size: "L", sku: "KAF-L" });
    await c.from("makers").insert({ business_id: business.id, name: "Tunde Tailor", trade: "tailor" });
    const { data: customer } = await c.from("customers").insert({ business_id: business.id, full_name: "Ife Bello", phone: "0803 555 0199" }).select("id").single();
    const { data: order, error } = await c.rpc("create_order", {
      p_business_id: business.id, p_customer_id: customer!.id, p_idempotency_key: randomUUID(),
      p_items: [{ description: "Wrap dress, made to measure", variant_id: p2.variant, quantity: 1, unit_price_minor: 4500000, item_type: "made_to_order" }],
    });
    if (error || !order) throw new Error(`create_order failed: ${error?.message}`);
    orderId = order as string;
    const { error: cError } = await c.rpc("confirm_order", { p_order: orderId });
    if (cError) throw new Error(`confirm_order failed: ${cError.message}`);
    const { data: items } = await admin().from("order_items").select("id").eq("order_id", orderId);
    const { data: job } = await admin().from("production_jobs").select("id").in("order_item_id", (items ?? []).map((i) => i.id)).single();
    jobId = job!.id;
  });

  await test.step("the front office counts a product and a new material, with their costs, and sends the list", async () => {
    await signIn(page, office, `/w/${business.slug}/stock/opening/add`);
    await expect(page.getByRole("heading", { level: 1, name: "Add opening stock" })).toBeVisible();

    await page.getByLabel("Item", { exact: true }).fill("kaftan");
    await page.getByRole("button", { name: /Silk kaftan/ }).click();
    await page.getByLabel("How many").fill("3");
    await page.getByRole("button", { name: "Add to my list" }).click();
    await expect(page.getByText("Enter what one unit cost the business.")).toBeVisible(); // the cost is required
    await page.getByLabel(/^Cost per/).fill("25000");
    await page.getByRole("button", { name: "Add to my list" }).click();
    await expect(page.getByText("Your list · 1 item")).toBeVisible();

    await page.getByLabel("Item", { exact: true }).fill("White lining");
    await page.getByRole("button", { name: /as a new material/ }).click();
    await page.getByLabel("Counted in").selectOption("m");
    await page.getByLabel("Category").selectOption("Linings & interfacing");
    await page.getByLabel("Colour").fill("White");
    await page.getByLabel(/^Cost per/).fill("1500");
    await page.getByLabel("How many").fill("10");
    await page.getByLabel("Where is it?").selectOption({ label: "Raw material store" });
    await page.getByRole("button", { name: "Add to my list" }).click();
    await expect(page.getByText("Your list · 2 items")).toBeVisible();

    await page.getByRole("button", { name: "Send for approval" }).click();
    await yes();
    await expect(page.getByText("Sent. An owner will check and approve it.")).toBeVisible();
  });

  await test.step("the front office adds a product with its selling and cost price (both required)", async () => {
    await page.goto(`/w/${business.slug}/stock/products/new`);
    await page.getByLabel("Product name").fill("Beaded clutch");
    await page.getByRole("button", { name: /^Create product/ }).click();
    await expect(page.getByText("Enter the selling price, like 45000.")).toBeVisible();
    await page.getByLabel("Selling price (₦)").fill("30000");
    await page.getByLabel("Cost price (₦)").fill("12000");
    await page.getByRole("button", { name: /^Create product/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Beaded clutch" })).toBeVisible();
    await expect(page.getByText("₦30,000").first()).toBeVisible();
  });

  await test.step("the owner approves the list and it becomes stock", async () => {
    const ownerPage = await newUserPage(browser);
    const { data: batch } = await admin().from("opening_batches").select("id")
      .eq("business_id", business.id).eq("status", "draft").single();
    await signIn(ownerPage, owner, `/w/${business.slug}/stock/opening/${batch!.id}`);
    await expect(ownerPage.getByText("Bisi Office", { exact: false }).first()).toBeVisible();
    await expect(ownerPage.getByRole("button", { name: "Send back to fix" })).toBeVisible();
    await ownerPage.getByRole("button", { name: "Approve and post" }).click();
    await yes(ownerPage);
    await expect(ownerPage.getByText("Approved and posted.", { exact: false })).toBeVisible();
    await expect.poll(() => onHand(business.id, "KAF-L", "Finished goods / showroom")).toBe(3);
    const { data: lining } = await admin().from("stock_items").select("code, cost_missing").eq("business_id", business.id).eq("name", "White lining").single();
    expect(lining?.cost_missing).toBe(false);
    expect(lining?.code).toMatch(/^LIN-/);
    await expect.poll(() => onHand(business.id, lining!.code, "Raw material store")).toBe(10);
    await ownerPage.context().close();
  });

  await test.step("quantities typed as a note are counted in bulk, wait visibly, and become stock (owner report 2026-12-30)", async () => {
    const pmPage = await newUserPage(browser);
    const { error } = await pm.client.from("stock_items").insert([
      { business_id: business.id, kind: "raw_material", name: "Green fabric", category: "Fabric", colour: "Green", specs: "20 yards", base_unit: "m", list_cost: 200000 },
      { business_id: business.id, kind: "raw_material", name: "Pink lining", category: "Linings & interfacing", colour: "Pink", specs: "4", base_unit: "m", list_cost: 70000 },
    ] as never);
    if (error) throw new Error(error.message);
    await signIn(pmPage, pm, `/w/${business.slug}/stock?kind=raw_material`);
    await pmPage.getByRole("link", { name: "Enter quantities" }).click();
    await expect(pmPage.getByLabel(/^How many Green fabric/)).toHaveValue("20");
    await expect(pmPage.getByLabel(/^Unit for Green fabric/)).toHaveValue("yd");
    // Rolls or yards? A bare number asks.
    await pmPage.getByRole("button", { name: /send for approval/ }).click();
    await expect(pmPage.getByText(/Choose the unit for Pink lining/)).toBeVisible();
    await pmPage.getByLabel(/^Unit for Pink lining/).selectOption("roll");
    await expect(pmPage.getByText(/price saved for one metre will be used for one roll/)).toBeVisible();
    await pmPage.getByRole("button", { name: /send for approval/ }).click();
    await expect(pmPage).toHaveURL(/\/stock\/opening\/[0-9a-f-]{36}/);
    await pmPage.goto(`/w/${business.slug}/stock?kind=raw_material`);
    await expect(pmPage.getByText("+20 yd waiting for approval")).toBeVisible();
    await pmPage.context().close();

    const ownerPage = await newUserPage(browser);
    await signIn(ownerPage, owner, `/w/${business.slug}/stock?kind=raw_material`);
    await ownerPage.getByRole("link", { name: "Check and approve" }).click();
    await ownerPage.getByRole("button", { name: "Approve and post" }).click();
    await yes(ownerPage);
    await expect(ownerPage.getByText("Approved and posted.", { exact: false })).toBeVisible();
    await ownerPage.goto(`/w/${business.slug}/reports/stock-by-location`);
    await expect(ownerPage.getByRole("row", { name: /Pink lining/ })).toContainText("roll");
    await ownerPage.goto(`/w/${business.slug}/stock?kind=raw_material`);
    await expect(ownerPage.getByRole("link", { name: /Green fabric/ })).toContainText("20 yd");
    await ownerPage.context().close();
  });

  await test.step("adding a material with how many you have puts it on the stock list (owner report 2026-12-13)", async () => {
    const pmPage = await newUserPage(browser);
    await signIn(pmPage, pm, `/w/${business.slug}/stock/items/new`);
    await pmPage.getByLabel("Category").selectOption({ label: "Threads" });
    await pmPage.getByLabel("Name").fill("Orange thread");
    await pmPage.getByLabel("Colour").fill("Orange");
    await pmPage.getByLabel("Counted in (base unit)").selectOption("pc");
    await pmPage.getByLabel(/^Price per pc/).fill("200");
    await expect(pmPage.getByLabel("Pack it comes in")).toBeVisible();
    await pmPage.getByLabel("How many pc do you have?").fill("25");
    await pmPage.getByRole("button", { name: "Save item" }).click();
    // It lands on the stock list, ready to send to an owner.
    await expect(pmPage).toHaveURL(/\/stock\/opening\/add/);
    await expect(pmPage.getByText("Orange thread").first()).toBeVisible();
    const { data: line } = await admin().from("opening_batch_lines").select("quantity, stock_items!inner(name)")
      .eq("business_id", business.id).eq("stock_items.name", "Orange thread").single();
    expect(Number(line?.quantity)).toBe(25);
    const { data: item } = await admin().from("stock_items").select("id").eq("business_id", business.id).eq("name", "Orange thread").single();
    await pmPage.goto(`/w/${business.slug}/stock/items/${item!.id}`);
    await expect(pmPage.getByText(/counted and waiting on a stock list/)).toBeVisible();
    await expect(pmPage.getByText(/hasn.t been sent yet/)).toBeVisible();
    await pmPage.context().close();
  });

  await test.step("the front office adds a photo and measurements to the order", async () => {
    // Browser errors, printed if the upload fails, so CI says why.
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
    page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") posts.push(`sent ${r.url()}`); });
    page.on("requestfinished", (r) => { if (r.method() === "POST") posts.push("finished"); });
    page.on("requestfailed", (r) => { if (r.method() === "POST") posts.push(`failed ${r.failure()?.errorText}`); });
    await page.goto(`/w/${business.slug}/orders/${orderId}`);
    // Measurements first: the sheet only opens once the page is interactive (a file picked before then is lost).
    await expect(async () => {
      await page.getByRole("button", { name: "Add measurements" }).click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole("dialog").getByLabel("Bust", { exact: true }).fill("36");
    await page.getByRole("dialog").getByLabel("Waist", { exact: true }).fill("30.5");
    await page.getByRole("button", { name: "Save measurements" }).click();
    await expect(page.getByText("36 in")).toBeVisible();
    await expect(page.getByText("30.5 in")).toBeVisible();

    await page.locator('input[type="file"][accept="image/*"]').setInputFiles({ name: "dress.png", mimeType: "image/png", buffer: PNG });
    // The toast says whether the upload worked (and why not, if it didn't).
    try {
      await expect(page.locator("[data-sonner-toast]").first()).toContainText("Photo added", { timeout: 20_000 });
    } catch (e) {
      const toasts = await page.locator("[data-sonner-toast]").allTextContents();
      const label = await page.locator("label", { has: page.locator('input[type="file"]') }).textContent();
      throw new Error(`Photo upload didn't confirm. Toasts: ${JSON.stringify(toasts)}. Button: ${label}. POSTs: ${posts.join(", ") || "none"}. Browser: ${errors.join(" | ") || "none"}`, { cause: e });
    }
    await expect(page.getByRole("button", { name: "View photo" })).toBeVisible({ timeout: 15_000 });
  });

  await test.step("the production manager sees them on the job, without the customer's details", async () => {
    const pmPage = await newUserPage(browser);
    // The job waits under "New from orders" until someone picks it up.
    await signIn(pmPage, pm, `/w/${business.slug}/production`);
    await expect(pmPage.getByRole("heading", { name: "New from orders · 1" })).toBeVisible();
    await pmPage.getByRole("link", { name: "Pick up" }).click();
    await expect(pmPage).toHaveURL(new RegExp(`/production/${jobId}$`));
    await expect(pmPage.getByRole("heading", { name: "Get this job started" })).toBeVisible();
    await expect(pmPage.getByText(/^From order /)).toBeVisible();
    await expect(pmPage.getByRole("button", { name: "View photo" })).toBeVisible();
    await expect(pmPage.getByText("36 in")).toBeVisible();
    await expect(pmPage.getByText("Ife Bello")).toHaveCount(0);
    await expect(pmPage.getByRole("button", { name: "Add measurements" })).toHaveCount(0);

    // Step 1: choose the tailor.
    await pmPage.getByRole("button", { name: "Choose a maker" }).click();
    await pmPage.getByRole("dialog").getByLabel("Maker").selectOption({ label: "Tunde Tailor" });
    await pmPage.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(pmPage.getByRole("button", { name: "Change maker", exact: true })).toBeVisible();
    // Step 2: the recipe's materials came with the job; add more, several at once, from stock.
    await pmPage.getByRole("button", { name: "Add more materials", exact: true }).click();
    const sheet = pmPage.getByRole("dialog");
    const pick = async (n: number, name: string, qty: string) => {
      const select = sheet.getByLabel(`Material ${n}`, { exact: true });
      const value = await select.locator("option", { hasText: name }).getAttribute("value");
      await select.selectOption(value!);
      await sheet.getByLabel("Total for the job").nth(n - 1).fill(qty);
    };
    await pick(1, "White lining", "2");
    await sheet.getByRole("button", { name: "Add another material" }).click();
    // Finished goods are not offered as materials.
    await expect(sheet.getByLabel("Material 2", { exact: true }).locator("option", { hasText: "Silk kaftan" })).toHaveCount(0);
    const zip = await sheet.getByLabel("Material 2", { exact: true }).locator("option", { hasText: "ZIP-20" }).getAttribute("value");
    await sheet.getByLabel("Material 2", { exact: true }).selectOption(zip!);
    await sheet.getByLabel("Total for the job").nth(1).fill("2");
    await sheet.getByRole("button", { name: "Save 2 materials" }).click();
    await expect(pmPage.locator("[data-sonner-toast]").first()).toContainText("2 materials planned");
    await expect(pmPage.getByRole("listitem").filter({ hasText: "White lining" }).filter({ hasText: "Planned 2 m" })).toBeVisible();
    await expect(pmPage.getByRole("listitem").filter({ hasText: "Metal zip 20 cm" }).filter({ hasText: "Planned 2 pc" })).toBeVisible();
    await pmPage.goto(`/w/${business.slug}/production`);
    await expect(pmPage.getByRole("heading", { name: /New from orders/ })).toHaveCount(0);
    await pmPage.context().close();
  });
});

// Run against the local app with Node, playwright-core and Chrome.
"use strict";
const assert = require("node:assert/strict");
const base = "http://127.0.0.1:8400";
const { chromium } = require("playwright-core");
const org = require("../config/cities/bari.demo.json").organizations[0];
const event = org.events[0];

async function check() {
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  try {
    const page = await browser.newPage({ locale: "en", viewport: { width: 360, height: 740 } });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.routeWebSocket("**/*", () => {});
    await page.route("**/*", route => new URL(route.request().url()).origin === base
      ? route.continue() : route.abort());
    const cities = await (await page.request.get(base + "/api/cities")).json();
    assert(cities.some(city => city.id === "bari"));
    await page.goto(base + "/?city=bari.demo");
    await page.getByRole("link", { name: "Open Bari" }).click();
    await page.getByText(/Map unavailable/).waitFor();
    // Deliver an event without a geohash at the verified relay boundary.
    const city = await page.evaluate(() => state.city);
    const node = {
      id: "original", pubkey: city.trustedPublishers[0] || "demo", kind: 31923, d: "concert",
      createdAt: 1, title: event.title, description: event.desc, location: org.venue,
      start: Math.floor(Date.now() / 1000) + 2 * 86400, a11y: event.a11y, cats: event.cats,
      price: { amount: event.priceSat, unit: "sat" },
    };
    const deliver = data => page.evaluate(node =>
      state.pool.onEvent({ type: "event", node }), data);
    await deliver(node);
    const item = page.getByRole("button", { name: new RegExp(event.title) });
    await item.waitFor();
    const slider = page.getByRole("slider");
    await slider.press("Home");
    assert.equal(await item.count(), 0);
    await slider.press("End");
    await item.press("Enter");
    const dialog = page.getByRole("dialog", { name: event.title });
    await dialog.getByText(event.desc).waitFor();
    await dialog.getByText(/Wheelchair accessible/).waitFor();
    await dialog.getByRole("button", { name: /Buy ticket/ }).waitFor();
    const updated = { ...node, id: "updated", createdAt: 2, price: { amount: 42, unit: "sat" } };
    await deliver(updated);
    await dialog.getByText(/Buy ticket — 42 sat/).waitFor();
    await deliver(node);
    await page.keyboard.press("Escape");
    assert(await item.evaluate(el => el === document.activeElement));
    await page.locator("#access-panel summary").click();
    await page.getByRole("checkbox", { name: "Step-free access" }).check();
    assert.equal(await item.count(), 0);
    await page.getByRole("checkbox", { name: "Step-free access" }).uncheck();
    await page.locator("#lang-toggle").click();
    await item.press("Space");
    // Hold the wallet response while switching events. No funds are used.
    await page.evaluate(() => {
      state.wallet.requestTicket = node => new Promise(resolve => {
        window.complete = () => resolve({});
        window.amount = node.price.amount;
      });
    });
    await dialog.getByText(/Acquista biglietto — 42 sat/).click();
    assert.equal(await page.evaluate(() => window.amount), 42);
    await page.keyboard.press("Escape");
    await deliver({ ...node, id: "second", d: "other", title: "Other event" });
    await page.getByRole("button", { name: /Other event/ }).click();
    await page.evaluate(() => window.complete());
    assert(await page.locator(".buy-btn").isEnabled());
    assert.equal(await page.locator("#event-details .wallet-msg").textContent(), "");
    await page.evaluate(() => {
      state.wallet.requestTicket = async () => { throw new Error("Mint unavailable"); };
    });
    await page.locator(".buy-btn").click();
    await page.getByText("Mint unavailable").waitFor();
    assert(await page.locator(".buy-btn").isEnabled());
    await page.keyboard.press("Escape");
    await item.click();
    await dialog.getByText(/Biglietto acquistato/).waitFor();
    assert(await dialog.locator(".buy-btn").isDisabled());
    assert.deepEqual(errors, []);
    await demo(browser);
  } finally {
    await browser.close();
  }
}

/** The default page, as a first visitor in another time zone would use it. */
async function demo(browser) {
  const page = await browser.newPage({ locale: "en", timezoneId: "America/New_York" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === base
    ? route.continue() : route.abort());
  await page.goto(base);
  await page.getByText(/An evening in Bari/).waitFor();
  const events = page.locator(".event-item");
  await events.nth(5).waitFor();
  assert.equal(await events.count(), 6);
  assert.match(await events.first().innerText(), /^tomorrow\s+10:00/);
  const concert = page.getByRole("button", { name: new RegExp(event.title) });
  assert.match(await concert.innerText(), /20:30/);
  // Altered events are dropped: a wrong id, then a right id nobody signed.
  assert.equal(await page.evaluate(() => {
    // As text, like a relay's: nostr-tools marks the objects it has verified.
    const event = JSON.parse(JSON.stringify(state.city.demoEvents.find(ev => ev.kind === 31923)));
    event.content = "forged";
    event.created_at++;
    state.pool.ingest({ ...event, id: "0".repeat(64) }, "test");
    state.pool.ingest({ ...event, id: NostrTools.getEventHash(event) }, "test");
    return [...state.nodes.values()].some(node => node.description === "forged");
  }), false);
  assert.equal(await page.evaluate(() => state.pool.rejected), 2);
  // Buy with a practice invoice, closing and reopening the event on the way.
  await concert.click();
  await page.getByRole("button", { name: /Buy ticket — 210 sat/ }).click();
  await page.locator(".invoice svg").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(2500);      // long enough for the closed page to stop asking
  await concert.click();
  await page.getByRole("button", { name: "Pay with practice money" }).click();
  await page.getByText(/Ticket purchased/).waitFor();
  await page.getByRole("button", { name: "Show ticket" }).click();
  // The door takes it once; the takings can be cashed out.
  const balance = page.locator("#wallet-balance");
  assert.equal(await balance.innerText(), "0 sat");
  const door = page.getByRole("button", { name: "Try it at the door" });
  await door.click();
  await page.getByText(/Accepted: 210 sat/).waitFor();
  assert.equal(await balance.innerText(), "210 sat");
  await door.click();
  await page.getByText(/Refused: already used/).waitFor();
  await page.getByRole("button", { name: "Use a practice invoice" }).click();
  await page.getByRole("button", { name: "Pay invoice" }).click();
  await page.getByText(/Paid 208 sat/).waitFor();
  assert.equal(await balance.innerText(), "1 sat");
  // A practice wallet must leave nothing in the real one.
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  assert.deepEqual(errors, []);
  // Without HTTPS the events still show, but nothing can be bought.
  const plain = await browser.newPage({ locale: "en" });
  await plain.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "city.example") return route.abort();
    return route.fulfill({ response: await route.fetch({ url: base + url.pathname + url.search }) });
  });
  await plain.goto("http://city.example/");
  await plain.getByRole("button", { name: new RegExp(event.title) }).click();
  await plain.getByText(/only on localhost or HTTPS/).waitFor();
  assert(await plain.locator(".buy-btn").isDisabled());
}

check().then(() => console.log("Event browsing passed"),
             error => { console.error(error.message); process.exitCode = 1; });

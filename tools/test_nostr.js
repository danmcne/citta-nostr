// Two independent browser sessions and a loopback WebSocket relay. No public traffic.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
const { WebSocketServer } = require("ws");
const { once } = require("node:events");
const base = "http://127.0.0.1:8400";

async function check() {
  const relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  const url = "ws://127.0.0.1:" + relay.address().port;
  const posts = [];
  let response = "reject";
  const send = (peer, ...data) => peer.send(JSON.stringify(data));
  relay.on("connection", peer => peer.on("message", raw => {
    const [type, message, filter] = JSON.parse(raw);
    if (type === "REQ" && filter.kinds.includes(31923)) {
      peer.sub = message;
      for (const ev of posts) send(peer, "EVENT", peer.sub, ev);
    }
    if (type !== "EVENT") return;
    if (response === "reject") return send(peer, "OK", message.id, false, "restricted: members only");
    posts.push(message);
    for (const client of relay.clients) {
      if (client.sub) send(client, "EVENT", client.sub, message);
    }
    if (response === "disconnect") return peer.close();
    send(peer, "OK", message.id, true, "");
  }));
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  const errors = [];
  try {
    async function visitor(tag = "bari", trusted = []) {
      const page = await browser.newPage({ locale: "en", timezoneId: "Europe/Rome" });
      page.setDefaultTimeout(5000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/*", async route => {
        const path = new URL(route.request().url());
        if (path.origin !== base) return route.abort();
        if (path.pathname !== "/api/cities/bari") return route.continue();
        const city = await (await route.fetch()).json();
        await route.fulfill({ json: { ...city, relays: [url], communityTag: tag,
          trustedPublishers: trusted, trustedPlaces: trusted } });
      });
      await page.goto(base + "/?city=bari");
      await page.getByText("● 1/1").waitFor();
      return page;
    }
    const reader = await visitor();
    const author = await visitor();
    await author.locator("#publish-open").click();
    await author.locator("#connect-signer").click();
    await author.getByText(/NIP-07/).waitFor();
    await author.evaluate(() => {
      const key = NostrTools.generateSecretKey();
      window.nostr = {
        getPublicKey: async () => NostrTools.getPublicKey(key),
        signEvent: async ev => NostrTools.finalizeEvent(ev, key),
      };
    });
    const connect = author.locator("#connect-signer");
    const result = author.locator("#publish-result");
    const submit = author.getByRole("button", { name: "Sign and publish" });
    const field = name => author.locator(`#listing [name="${name}"]`);
    await connect.click();
    await field("heading").fill("Evening concert");
    await field("venue").fill("Auditorium");
    await field("start").fill(await author.evaluate(() => localDate(nowSeconds() + 7200)));
    await field("lat").fill("41.12");
    await field("lng").fill("16.87");
    await field("price").fill("50");
    await author.locator('#listing input[value="wheelchair"]').check();
    await submit.click();
    await result.getByText(/restricted: members only/).waitFor();
    assert.equal(await reader.locator(".event-item").count(), 0);
    response = "disconnect";
    await submit.click();
    await result.getByText(/No reply/).waitFor();
    await reader.getByText("Evening concert").click();
    await reader.getByRole("button", { name: /Buy ticket — 50 sat/ }).waitFor();
    // A real price edit while a buyer is looking at an unpaid quote.
    await reader.evaluate(() => {
      const mint = new DemoMint();
      state.wallet = new CashuWallet(["https://practice-mint.invalid"],
        { request: mint.request, store: memoryStore() });
    });
    await reader.locator(".buy-btn").click();
    await reader.locator(".invoice svg").waitFor();
    response = "accept";
    await author.waitForFunction(() => document.getElementById("relay-status").classList.contains("ok"));
    await submit.click();
    await result.getByText(/confirmed by 1\/1/).waitFor();
    assert.equal(posts[0].id, posts[1].id);
    await connect.click();
    await field("listing").selectOption({ label: "Edit · Evening concert" });
    await field("price").fill("65");
    await submit.click();
    await reader.getByRole("button", { name: /Buy ticket — 65 sat/ }).waitFor();
    assert(await reader.locator(".invoice").isHidden());
    await reader.getByText(/price changed/).waitFor();
    assert.equal(await reader.evaluate(() => state.wallet.jobs().length), 1);
    assert.equal(await reader.locator(".event-item").count(), 1);
    assert.deepEqual(posts[2].tags.find(t => t[0] === "d"), posts[0].tags.find(t => t[0] === "d"));
    await connect.click();
    await field("listing").selectOption({ label: "New place" });
    await field("heading").fill("Box office");
    await field("venue").fill("Auditorium");
    await field("lat").fill("41.12");
    await field("lng").fill("16.87");
    await field("ecash").check();
    await submit.click();
    await reader.waitForFunction(() => [...state.places.values()].some(p => p.name === "Box office" && p.acceptsEcash));
    const other = await visitor("another-city");
    const restricted = await visitor("bari", ["0".repeat(64)]);
    await reader.reload();
    await reader.getByText("Evening concert").waitFor();
    assert.equal(await reader.locator(".event-item").count(), 1);
    for (const page of [other, restricted]) {
      assert.deepEqual(await page.evaluate(() => [state.nodes.size, state.places.size]), [0, 0]);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    relay.close();
  }
}

check().then(() => console.log("Nostr publishing and synchronization passed"),
  error => { console.error(error); process.exitCode = 1; });

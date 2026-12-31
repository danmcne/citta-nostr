// The wallet must never lose or invent money, whatever the connection does.
// Runs the real wallet and cashu-ts in Chrome against the practice mint, and
// breaks the connection before or after chosen requests. Needs the local app,
// playwright-core and Chrome; see README.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

/** Runs in the page. Returns a list of [what, actual, expected]. */
async function scenarios() {
  const MINT = "https://practice-mint.invalid";
  const event = { kind: 31923, pubkey: "org", d: "concert", title: "Concert", start: 1,
                  price: { amount: 210, unit: "sat" } };
  const results = [];
  const check = (what, actual, expected = true) => results.push([what, actual, expected]);
  const failure = async promise => {
    try { await promise; return "no error"; } catch (error) { return explain(error); }
  };

  const mint = new DemoMint();
  let cut = null;                 // { path, when } breaks the next such request
  const request = async args => {
    const hit = cut && args.endpoint.endsWith(cut.path) && cut.when;
    if (hit) cut = null;
    await new Promise(resolve => setTimeout(resolve, 5));   // let two tabs overlap
    if (hit === "before") throw new cashuts.NetworkError("never arrived");
    const reply = await mint.request(args);
    if (hit === "after") throw new cashuts.NetworkError("reply lost");
    return reply;
  };
  /** A visitor whose page can be closed and opened again. */
  const visitor = () => {
    const store = memoryStore();
    const open = () => new CashuWallet([MINT], { request, store });
    return { wallet: open(), reopen() { this.wallet = open(); return this.wallet; } };
  };
  const buyer = visitor(), door = visitor();
  const worth = token => Number(cashuts.getTokenMetadata(token).amount);

  // Buying: nothing before payment, exactly one ticket after it.
  let job = await buyer.wallet.requestTicket(event);
  check("unpaid invoice gives no ticket", await buyer.wallet.run(job.id), null);
  check("the same invoice is offered again",
        buyer.wallet.openInvoice("31923:org:concert", 210)?.id, job.id);
  mint.pay(job.quote);
  cut = { path: "/v1/mint/bolt11", when: "after" };
  check("lost ticket is reported", await failure(buyer.wallet.run(job.id)), t("mint_silent"));
  check("no ticket yet", buyer.wallet.tickets().length, 0);
  await buyer.reopen().resume();
  check("lost ticket recovered after reopening",
        buyer.wallet.tickets().map(ticket => worth(ticket.token)), [210]);
  check("nothing left to do", buyer.wallet.jobs().length, 0);

  // Two tabs run the same paid job: still one ticket.
  job = await buyer.wallet.requestTicket(event);
  mint.pay(job.quote);
  const tabs = [buyer.wallet, buyer.reopen()];
  await Promise.all(tabs.map(tab => tab.mintInfo()));
  check("two tabs, no errors", await failure(Promise.all(tabs.map(tab => tab.run(job.id)))), "no error");
  check("one ticket per payment", buyer.wallet.tickets().length, 2);

  // The door: works once, for whoever comes first.
  const [first, second] = buyer.wallet.tickets().map(ticket => ticket.token);
  check("door accepts", await door.wallet.receive(first),
        { amount: 210, token: null, memo: "Concert" });
  check("door refuses a copy", await failure(door.wallet.receive(first)), t("already_used"));
  check("balance counts it once", door.wallet.balance().amount, 210);
  check("holder learns it was used", await failure(buyer.wallet.receive(first)), t("already_used"));
  check("only that ticket is marked", buyer.wallet.tickets().map(ticket => Boolean(ticket.used)),
        [true, false]);

  // Redeeming, with the request or the reply lost.
  cut = { path: "/v1/swap", when: "after" };
  check("lost redemption is reported", await failure(door.wallet.receive(second)), t("mint_silent"));
  await door.reopen().resume();
  check("lost redemption recovered", door.wallet.balance().amount, 420);

  // Sending: the balance plus the token always make the whole.
  for (const when of ["before", "after"]) {
    cut = { path: "/v1/swap", when };
    await failure(door.wallet.send(50));
    check(`balance holds the rest (${when})`, door.wallet.balance().amount < 420);
    await door.reopen().resume();
    const [token] = door.wallet.pending();
    check(`token recovered (${when})`, [worth(token), door.wallet.balance().amount], [50, 370]);
    await door.wallet.receive(token);
    check(`token taken back (${when})`,
          [door.wallet.balance().amount, door.wallet.pending().length], [420, 0]);
  }

  // Two payments at once must not spend the same money twice.
  const sends = [door.wallet.send(400), door.wallet.send(400)];
  check("only one of two sends goes through", await Promise.all(sends.map(failure)),
        ["no error", t("wallet_changed")]);
  check("and the rest stays", door.wallet.balance().amount, 20);
  await door.wallet.receive(door.wallet.pending()[0]);

  // Paying from the balance makes an ordinary ticket.
  await door.wallet.send(210, event);
  check("ticket from balance", [worth(door.wallet.tickets()[0].token), door.wallet.balance().amount],
        [210, 210]);

  // Cashing out: too much, lost reply, failed payment, then all of it.
  check("too much names the limit", await failure(door.wallet.cashOut(mint.invoice(210))),
        t("cash_out_short")(208));
  check("and takes nothing", door.wallet.balance().amount, 210);
  cut = { path: "/v1/melt/bolt11", when: "after" };
  check("lost payment is reported", await failure(door.wallet.cashOut(mint.invoice(100))),
        t("mint_silent"));
  await door.reopen().resume();
  check("paid once, change recovered", door.wallet.balance().amount, 109);
  cut = { path: "/v1/melt/bolt11", when: "before" };
  await failure(door.wallet.cashOut(mint.invoice(50)));
  check("unpaid cash-out says so", (await door.reopen().resume()).map(explain), [t("cash_out_failed")]);
  check("and returns the money", door.wallet.balance().amount, 109);
  check("cash out", await door.wallet.cashOut(mint.invoice(107)), { amount: 107 });
  check("one sat of change", door.wallet.balance().amount, 1);

  // Things that must be refused outright.
  check("no overdraft", await failure(door.wallet.send(5000)), t("balance_short"));
  check("no fractions", await failure(door.wallet.send(1.5)), t("bad_amount"));
  check("no other mint", await failure(new CashuWallet(["https://other.invalid"], { store: memoryStore() })
    .receive(second)), t("wrong_mint"));
  const cheat = new DemoMint();
  const greedy = new CashuWallet([MINT], { store: memoryStore(), request: async args => {
    const reply = await cheat.request(args);
    return args.endpoint.endsWith("/v1/mint/quote/bolt11")
      ? { ...reply, request: cheat.invoice(2100) } : reply;
  } });
  check("no invoice above the price", /does not match/.test(await failure(greedy.requestTicket(event))));
  // Network separation, using the practice mint as a transport test double.
  const test = new CashuWallet([MINT], { network: "testnet", request: mint.request });
  const main = new CashuWallet([MINT], { network: "mainnet", request: mint.request });
  const testQuote = await test.requestTicket(event);
  check("testnet quote isolated", [test.jobs().length, main.jobs().length], [1, 0]);
  check("testnet quote rejected on mainnet", await failure(main.requestTicket(event)), t("wrong_network"));
  check("mainnet payout rejected before any request", await failure(test.cashOut("lightning:lnbc10n1example")),
        t("wrong_network"));
  check("signet is not testnet", test.matchesNetwork("lntbs10n1example"), false);
  check("regtest is not mainnet", main.matchesNetwork("lnbcrt10n1example"), false);
  check("uppercase testnet", test.matchesNetwork(testQuote.request.toUpperCase()));
  check("mainnet prefix", main.matchesNetwork("lnbc10n1example"));
  check("mainnet quote rejected on testnet", test.matchesNetwork("lnbc10n1example"), false);
  check("no job for a refused invoice", main.jobs().length, 0);
  return results;
}

async function check() {
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  try {
    const page = await browser.newPage({ locale: "en" });
    await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue() : route.abort());
    await page.goto("http://127.0.0.1:8400/");
    await page.locator(".event-item").first().waitFor();
    const results = await page.evaluate(scenarios);
    for (const [what, actual, expected] of results) assert.deepEqual(actual, expected, what);
    console.log(`Wallet passed: ${results.length} checks`);
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error.message); process.exitCode = 1; });

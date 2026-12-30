// Città Nostr — practice mint for the demo.
//
// A Cashu mint that lives inside the page, so the demo needs no money, no
// account and no second server. The cryptography is cashu-ts's own; this file
// only keeps the mint's books. Its invoices are made up: pay() is the only way
// to settle one, and reloading the page forgets everything.
"use strict";

class DemoMint {
  constructor() {
    this.keys = cashuts.createNewMintKeys(16);
    this.mintQuotes = new Map();
    this.meltQuotes = new Map();
    this.spent = new Set();        // NUT-07 "Y" of every token already used
    this.signed = new Map();       // blinded message -> signature, for restore
    this.request = this.request.bind(this);
  }

  /** A testnet-style invoice no Lightning node will ever recognise. */
  invoice(sat) {
    // The last "1" of an invoice ends its amount, so the id must not have one.
    const id = crypto.randomUUID().replaceAll("-", "").replaceAll("1", "x");
    return `lntb${sat * 10}n1practice${id}`;
  }

  pay(quote) { this.mintQuotes.get(quote).state = "PAID"; }

  // cashu-ts calls this in place of fetch(). Nothing here awaits, so each
  // request is atomic.
  async request({ endpoint, requestBody: body }) {
    const [name, ...rest] = new URL(endpoint).pathname.split("/").slice(2);
    if (name === "info") return this.info();
    if (name === "keysets" || name === "keys") return this.keyset();
    if (name === "swap") return this.swap(body);
    if (name === "restore") return this.restore(body);
    if (name === "checkstate") {
      return { states: body.Ys.map(Y =>
        ({ Y, state: this.spent.has(Y) ? "SPENT" : "UNSPENT", witness: null })) };
    }
    if (rest[0] === "quote") {
      const quotes = name === "mint" ? this.mintQuotes : this.meltQuotes;
      if (rest[2]) return { ...quotes.get(rest[2]) };
      const quote = name === "mint" ? this.mintQuote(body) : this.meltQuote(body);
      quotes.set(quote.quote, quote);
      return { ...quote };
    }
    return name === "mint" ? this.mint(body) : this.melt(body);
  }

  refuse(code, detail) { throw new cashuts.MintOperationError(code, detail); }

  info() {
    const bolt11 = { methods: [{ method: "bolt11", unit: "sat" }], disabled: false };
    return {
      name: "Practice mint", version: "demo", pubkey: "", contact: [], demo: true,
      nuts: { 4: bolt11, 5: bolt11, 7: { supported: true }, 8: { supported: true },
              9: { supported: true } },
    };
  }

  keyset() {
    return { keysets: [{ id: this.keys.keysetId, unit: "sat", active: true,
                         input_fee_ppk: 0,
                         keys: cashuts.serializeMintKeys(this.keys.pubKeys) }] };
  }

  // ------------------------------------------------------------ bookkeeping

  /** Check that every token is genuine and unused; returns their total. */
  inspect(inputs) {
    const seen = new Set();
    for (const { amount, secret, C, id } of inputs) {
      const key = this.keys.privKeys[String(amount)];
      const bytes = new TextEncoder().encode(secret);
      if (id !== this.keys.keysetId || !key || !cashuts.verifyUnblindedSignature(
          { C: cashuts.pointFromHex(C), secret: bytes, id }, key)) {
        this.refuse(10001, "token could not be verified");
      }
      const Y = cashuts.hashToCurve(bytes).toHex(true);
      if (this.spent.has(Y) || seen.has(Y)) this.refuse(11001, "token already spent");
      seen.add(Y);
    }
    return { total: this.total(inputs), spend: () => seen.forEach(Y => this.spent.add(Y)) };
  }

  total(items) { return cashuts.sumProofs(items).toNumber(); }

  sign(outputs) {
    if (outputs.some(o => this.signed.has(o.B_))) this.refuse(10002, "outputs already signed");
    return outputs.map(({ amount, B_, id }) => {
      const signature = cashuts.createBlindSignature(cashuts.pointFromHex(B_),
        this.keys.privKeys[String(amount)], id);
      const result = { id, amount: cashuts.Amount.from(amount).toNumber(),
                       C_: signature.C_.toHex(true) };
      this.signed.set(B_, result);
      return result;
    });
  }

  restore({ outputs }) {
    const known = outputs.filter(o => this.signed.has(o.B_));
    return { outputs: known, signatures: known.map(o => this.signed.get(o.B_)) };
  }

  // ------------------------------------------------------------ operations

  mintQuote(body) {
    const amount = Number(body.amount);
    return { quote: crypto.randomUUID(), request: this.invoice(amount), amount, unit: "sat", state: "UNPAID",
             expiry: Math.floor(Date.now() / 1000) + 3600 };
  }

  mint({ quote: id, outputs }) {
    const quote = this.mintQuotes.get(id);
    if (quote.state === "UNPAID") this.refuse(20001, "invoice not paid");
    if (quote.state === "ISSUED") this.refuse(20002, "tokens already issued");
    if (this.total(outputs) !== quote.amount) this.refuse(11002, "amounts do not match");
    const signatures = this.sign(outputs);
    quote.state = "ISSUED";
    return { signatures };
  }

  swap({ inputs, outputs }) {
    const { total, spend } = this.inspect(inputs);
    if (this.total(outputs) !== total) this.refuse(11002, "amounts do not match");
    const signatures = this.sign(outputs);
    spend();
    return { signatures };
  }

  meltQuote({ request }) {
    const [, nano] = /^lntb(\d+)n1practice/.exec(request) || [];
    if (!nano) this.refuse(20000, t("practice_only"));
    return { quote: crypto.randomUUID(), request, amount: nano / 10, fee_reserve: 2,
             unit: "sat", state: "UNPAID", expiry: Math.floor(Date.now() / 1000) + 3600 };
  }

  melt({ quote: id, inputs, outputs = [] }) {
    const quote = this.meltQuotes.get(id);
    if (quote.state === "PAID") this.refuse(20006, "invoice already paid");
    const { total, spend } = this.inspect(inputs);
    if (total < quote.amount + quote.fee_reserve) this.refuse(11002, "not enough inputs");
    const routingFee = 1;
    const change = cashuts.splitAmount(total - quote.amount - routingFee, this.keys.pubKeys);
    const signatures = this.sign(change.map((amount, i) => ({ ...outputs[i], amount })));
    spend();
    quote.state = "PAID";
    return { ...quote, change: signatures };
  }
}

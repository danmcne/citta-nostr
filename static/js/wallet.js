// Città Nostr — Cashu wallet.
//
// cashu-ts speaks the protocol; this file decides what to keep. Cashu tokens
// are bearer money, so each operation is saved as a "job" before the mint hears
// of it, and is removed only once its outcome is known. After a lost reply or a
// closed page, resume() asks the mint what happened instead of guessing.
//
//   requestTicket  a Lightning invoice; once paid it becomes a ticket (NUT-04)
//   receive        claim a token, or a ticket at the door (NUT-03)
//   send           make a token, or a ticket, from the balance (NUT-03)
//   cashOut        pay a Lightning invoice from the balance (NUT-05)
"use strict";

const WALLET_STORE_KEY = "cittanostr.wallet.v2";
const WALLET_STORE_KEY_V1 = "cittanostr.wallet.v1";
const DAY = 86400;

// A payment that outlasts this stays saved and is checked again later.
cashuts.setGlobalRequestOptions({ requestTimeout: 30000 });

function browserStore(key) {
  return {
    load() {
      const data = JSON.parse(localStorage.getItem(key));
      if (data || key !== WALLET_STORE_KEY) return data;
      // v1 kept unredeemed pasted tokens
      const v1 = JSON.parse(localStorage.getItem(WALLET_STORE_KEY_V1));
      return { pending: (v1?.tokens || []).map(token => token.encoded) };
    },
    save(data) {
      localStorage.setItem(key, JSON.stringify(data));
      if (key === WALLET_STORE_KEY) localStorage.removeItem(WALLET_STORE_KEY_V1);
    },
  };
}

function memoryStore() {
  let saved = null;
  return { load: () => structuredClone(saved),
           save: data => { saved = structuredClone(data); } };
}

const trimUrl = url => url.replace(/\/+$/, "");
const plain = proofs => cashuts.serializeProofs(proofs).map(p => JSON.parse(p));
const total = proofs => proofs.reduce((sum, p) => sum + p.amount, 0);
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The mint answered, and the answer was no. Anything else is "don't know". */
const refused = error => cashuts.isMintOperationError(error) ||
                         error instanceof cashuts.StaleKeysetError;

const alreadySpent = error => error.code === 11001;

class CashuWallet {
  /**
   * @param {string[]} mints
   * @param {object} [options]
   * @param {Function} [options.request]  replaces fetch() (the practice mint)
   * @param {object} [options.store]
   * @param {string} [options.network]
   */
  constructor(mints, { request, store, network } = {}) {
    this.mints = (mints || []).map(trimUrl);
    this.request = request;
    this.network = network;
    const key = network === "testnet" || network === "mainnet"
      ? WALLET_STORE_KEY + "." + network : WALLET_STORE_KEY;
    this.store = store || browserStore(key);
    this.opened = new Map();       // mint url -> cashu-ts Wallet
  }

  // -------------------------------------------------------- storage

  _data() {
    return { proofs: {}, tickets: [], pending: [], jobs: [], ...this.store.load() };
  }

  /** One synchronous read-modify-write, so concurrent operations cannot
      overwrite each other. Nothing is saved if `edit` throws. */
  _change(edit) {
    const data = this._data();
    const result = edit(data);
    this.store.save(data);
    return result;
  }

  _held(mint) { return this._data().proofs[mint] || []; }

  /** Save a job, moving the proofs it will spend out of the balance. */
  _begin(job, spending = []) {
    return this._change(data => {
      const secrets = new Set(spending.map(p => p.secret));
      const held = data.proofs[job.mint] || [];
      const rest = held.filter(p => !secrets.has(p.secret));
      if (held.length - rest.length !== secrets.size) throw new Error(t("wallet_changed"));
      data.proofs[job.mint] = rest;
      const saved = { id: crypto.randomUUID(), created: nowSeconds(), ...job };
      data.jobs.push(saved);
      return saved;
    });
  }

  /** Remove a finished job and record its result in the same write. */
  _end(job, record = () => {}) {
    this._change(data => {
      data.jobs = data.jobs.filter(j => j.id !== job.id);
      data.proofs[job.mint] ||= [];
      record(data, data.proofs[job.mint]);
    });
  }

  // -------------------------------------------------------- reading

  balance() {
    const perMint = this.mints.map(mint => ({ mint, amount: total(this._held(mint)) }))
      .filter(entry => entry.amount > 0);
    return { amount: total(perMint), perMint };
  }

  tickets() { return this._data().tickets; }
  pending() { return this._data().pending; }
  jobs() { return this._data().jobs.filter(job => this.mints.includes(job.mint)); }

  /** An unpaid invoice for this event at this price that can still be paid. */
  openInvoice(eventKey, amount) {
    return this.jobs().find(job => job.kind === "ticket" && job.ticket.eventKey === eventKey &&
      job.amount === amount && this.matchesNetwork(job.request) && !this.expired(job));
  }

  expired(job) { return Boolean(job.expiry) && job.expiry <= nowSeconds(); }

  // -------------------------------------------------------- mint access

  async _open(url) {
    let wallet = this.opened.get(url);
    if (!wallet) {
      wallet = new cashuts.Wallet(
        new cashuts.Mint(url, { customRequest: this.request }), { unit: "sat" });
      await wallet.loadMint();
      this.opened.set(url, wallet);
    }
    return wallet;
  }

  /** What the mint says about itself. Test mints say here that they are one. */
  _notice(wallet) {
    const { description, motd } = wallet.getMintInfo();
    return [description, motd].filter(Boolean).join(" ");
  }

  async mintInfo() {
    return Promise.all(this.mints.map(async url => {
      try {
        const wallet = await this._open(url);
        const { name, version } = wallet.getMintInfo();
        return { url, ok: true, name: name || url, version: version || "",
                 notice: this._notice(wallet) };
      } catch (error) {
        return { url, ok: false, error: error.message };
      }
    }));
  }

  // -------------------------------------------------------- operations

  // Check the whole human-readable prefix. Signet (lntbs) and regtest
  // (lnbcrt) share the first letters of the other networks.
  matchesNetwork(invoice) {
    if (!this.network || this.network === "practice") return true;
    const separator = invoice.lastIndexOf("1");
    if (separator <= 0 || separator === invoice.length - 1) return false;
    const prefix = invoice.slice(0, separator).toLowerCase();
    const currency = /^(lnbc|lntb)(?:[1-9][0-9]*[munp]?)?$/.exec(prefix)?.[1];
    return (this.network === "testnet" && currency === "lntb") ||
           (this.network === "mainnet" && currency === "lnbc");
  }

  /** Ask for a Lightning invoice. Returns the saved job; run() it until paid. */
  async requestTicket(event) {
    const ticket = this._ticketFor(event);
    let failure = new Error(t("wallet_no_mints"));
    for (const mint of this.mints) {
      let wallet;
      try { wallet = await this._open(mint); } catch (error) { failure = error; continue; }
      const { quote, request, expiry } = await wallet.createMintQuoteBolt11(ticket.amount);
      if (!this.matchesNetwork(request)) throw new Error(t("wrong_network"));
      return this._begin({ kind: "ticket", mint, quote, request, expiry,
                           amount: ticket.amount, ticket, notice: this._notice(wallet) });
    }
    throw failure;
  }

  async receive(token) {
    const text = token.trim();
    const { mint: url, unit, memo } = cashuts.getTokenMetadata(text);
    const mint = trimUrl(url);
    if (unit !== "sat") throw new Error(t("single_mint"));
    if (!this.mints.includes(mint)) throw new Error(t("wrong_mint"));
    const wallet = await this._open(mint);
    const preview = await wallet.prepareSwapToReceive(text);
    const job = this._begin({ kind: "swap", mint, token: text,
      preview: cashuts.serializeSwapPreview(preview) });
    return { ...await this.run(job.id), memo };
  }

  /** Make a token worth `amount`. With `event`, keep it as a ticket instead. */
  async send(amount, event = null) {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error(t("bad_amount"));
    const mint = this.mints.find(url => total(this._held(url)) >= amount);
    if (!mint) throw new Error(t("balance_short"));
    const wallet = await this._open(mint);
    const preview = await wallet.prepareSwapToSend(amount, this._held(mint));
    return this.run(this._begin({ kind: "swap", mint, ticket: event && this._ticketFor(event),
      preview: cashuts.serializeSwapPreview(preview) }, preview.inputs).id);
  }

  async cashOut(invoice) {
    const request = invoice.trim().replace(/^lightning:/i, "");
    if (!this.matchesNetwork(request)) throw new Error(t("wrong_network"));
    const mint = this.mints.find(url => total(this._held(url)) > 0);
    if (!mint) throw new Error(t("wallet_empty"));
    const wallet = await this._open(mint);
    // Without NUT-08 the mint would keep whatever the inputs overpay.
    if (!wallet.getMintInfo().isSupported(8).supported) throw new Error(t("no_change"));
    const quote = await wallet.createMeltQuoteBolt11(request);
    const held = this._held(mint);
    const reserve = quote.fee_reserve;
    const { send } = wallet.selectProofsToSend(held, quote.amount.add(reserve), true);
    if (!send.length) {
      const fees = reserve.add(wallet.getFeesForProofs(held)).toNumber();
      throw new Error(t("cash_out_short")(Math.max(0, total(held) - fees)));
    }
    const preview = await wallet.prepareMelt("bolt11", quote, send);
    const job = this._begin({ kind: "payout", mint, quote: quote.quote,
      amount: quote.amount.toNumber(), inputs: plain(send),
      outputs: preview.outputData.map(o => cashuts.OutputData.serialize(o)) }, send);
    return this.run(job.id, preview);
  }

  /** Finish whatever earlier visits left undone. Returns the jobs' problems. */
  async resume() {
    const problems = [];
    for (const job of this.jobs()) {
      try { await this.run(job.id); } catch (error) { problems.push(error); }
    }
    return problems;
  }

  /** Take one saved job as far as the mint allows. Returns its result, or null
      while it waits. The lock keeps two tabs from doing the same job. */
  run(id, preview) {
    return navigator.locks.request(`cittanostr.${id}`, async () => {
      const job = this.jobs().find(j => j.id === id);
      if (!job) return null;
      const wallet = await this._open(job.mint);
      if (job.kind === "ticket") return this._runTicket(wallet, job);
      if (job.kind === "payout") return this._runPayout(wallet, job, preview);
      return this._runSwap(wallet, job);
    });
  }

  // -------------------------------------------------------- jobs

  async _runTicket(wallet, job) {
    const quote = await wallet.checkMintQuoteBolt11(job.quote);
    if (quote.state === "UNPAID") {
      if (job.expiry && nowSeconds() > job.expiry + DAY) this._end(job);
      return null;
    }
    let proofs;
    if (quote.state === "PAID") {
      const outputs = job.outputs?.map(o => cashuts.OutputData.deserialize(o));
      const preview = await wallet.prepareMint("bolt11", job.amount, quote, undefined,
        outputs && { type: "custom", data: outputs });
      this._setOutputs(job, preview.outputData.map(o => cashuts.OutputData.serialize(o)));
      try {
        proofs = await wallet.completeMint(preview);
      } catch (error) {
        // New keys at the mint: these outputs were never signed, so drop them.
        if (error instanceof cashuts.StaleKeysetError) this._setOutputs(job, undefined);
        throw error;
      }
    } else {
      proofs = await this._restore(wallet, job.outputs);
    }
    if (total(plain(proofs)) !== job.amount) throw new Error(t("restore_failed"));
    const ticket = { ...job.ticket, id: job.id, mint: job.mint,
                     token: this._encode(job.mint, proofs, job.ticket) };
    this._end(job, data => data.tickets.push(ticket));
    return ticket;
  }

  _setOutputs(job, outputs) {
    this._change(data => { data.jobs.find(j => j.id === job.id).outputs = outputs; });
  }

  async _runSwap(wallet, job) {
    const preview = cashuts.deserializeSwapPreview(job.preview);
    let keep, send;
    try {
      ({ keep, send } = await wallet.completeSwap(preview));
    } catch (error) {
      if (!refused(error)) throw error;
      // "Already spent" may be our own earlier request, whose reply was lost.
      keep = await this._restore(wallet, job.preview.keepOutputs);
      send = await this._restore(wallet, job.preview.sendOutputs);
      if (!keep.length && !send.length) {
        await this._cancel(wallet, job, preview.inputs, error);
        throw error;
      }
    }
    const token = send.length ? this._encode(job.mint, send, job.ticket) : null;
    this._end(job, (data, held) => {
      held.push(...plain(keep));
      if (job.ticket) data.tickets.push({ ...job.ticket, id: job.id, mint: job.mint, token });
      else if (token) data.pending.push(token);
      if (job.token) this._used(data, job.token);
    });
    return { amount: total(plain(token ? send : keep)), token };
  }

  async _runPayout(wallet, job, preview) {
    let refusal = new Error(t("cash_out_failed"));
    if (preview) {                 // the payment is requested once, never repeated
      try {
        const { quote, change } = await wallet.completeMelt(preview);
        if (quote.state === "PAID") return this._endPayout(job, change);
      } catch (error) {
        if (!refused(error)) throw error;
        refusal = error;
      }
    }
    const { state } = await wallet.checkMeltQuoteBolt11(job.quote);
    if (state === "PAID") return this._endPayout(job, await this._restore(wallet, job.outputs));
    if (state === "PENDING") return null;
    await this._cancel(wallet, job, job.inputs, refusal);
    throw refusal;
  }

  _endPayout(job, change) {
    this._end(job, (data, held) => held.push(...plain(change)));
    return { amount: job.amount };
  }

  /** The mint did not do it: put back what it still counts as unspent. */
  async _cancel(wallet, job, inputs, error) {
    const states = await wallet.checkProofsStates(inputs);
    if (states.some(s => s.state === "PENDING")) throw new Error(t("payment_pending"));
    const unspent = inputs.filter((_, i) => states[i].state === "UNSPENT");
    this._end(job, (data, held) => {
      if (!job.token) held.push(...plain(unspent));
      else if (alreadySpent(error)) this._used(data, job.token);
      else if (!cashuts.isMintOperationError(error)) data.pending.push(job.token);
    });
  }

  /** Rebuild the proofs the mint already signed for these saved outputs. */
  async _restore(wallet, saved = []) {
    if (!saved.length) return [];
    const mine = saved.map(o => cashuts.OutputData.deserialize(o));
    const { outputs, signatures } = await wallet.mint.restore(
      { outputs: mine.map(o => o.blindedMessage) });
    await wallet.ensureOperableKeysets(signatures.map(s => s.id));
    return wallet.createMeltChangeProofs(
      outputs.map(({ B_ }) => mine.find(o => o.blindedMessage.B_ === B_)), signatures);
  }

  // -------------------------------------------------------- tokens

  _ticketFor(event) {
    if (event.price?.unit !== "sat") throw new Error(t("sat_only"));
    return { eventKey: `${event.kind}:${event.pubkey}:${event.d}`, title: event.title,
             start: event.start, amount: event.price.amount, unit: "sat" };
  }

  _encode(mint, proofs, ticket) {
    return cashuts.getEncodedToken({ mint, proofs, unit: "sat", memo: ticket?.title },
                                   { removeDleq: true });
  }

  /** This token is worthless now, whoever redeemed it. */
  _used(data, token) {
    data.pending = data.pending.filter(p => p !== token);
    for (const ticket of data.tickets) if (ticket.token === token) ticket.used = true;
  }
}

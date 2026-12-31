// Città Nostr — main app controller (vanilla JS, no build step)
"use strict";

const CITY_ID = new URLSearchParams(location.search).get("city");
const ALL_DAYS = 31;            // slider max == "all dates"
const GRACE = 6 * 3600;         // keep events visible 6h after start w/o end

const state = {
  city: null,
  nodes: new Map(),             // "kind:pubkey:d" -> EventNode (latest wins)
  places: new Map(),            // "kind:pubkey:d" -> PlaceNode
  profiles: new Map(),          // pubkey -> kind-0 profile (latest wins)
  markers: new Map(),           // node key -> maplibregl.Marker
  placeMarkers: new Map(),
  a11y: new Set(),              // required accessibility features (AND)
  cat: null,                    // active category or null
  windowDays: 7,
  placeTypes: new Set(PLACE_TYPES),   // enabled place layers
  ecashOnly: false,
  map: null,
  pool: null,
  wallet: null,
};

// --------------------------------------------------------------- boot

async function boot() {
  applyStaticI18n();
  const url = CITY_ID ? `/api/cities/${encodeURIComponent(CITY_ID)}` : "/api/home";
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`${url} (HTTP ${response.status})`);
    state.city = await response.json();
  } catch (error) {
    console.error(url, error);
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = `${t("city_error")} · ${CITY_ID || url}. `;
    const link = document.createElement("a");
    link.href = "/?city=bari";
    link.textContent = t("default_city");
    message.append(link);
    document.querySelector(".topbar-right").hidden = true;
    document.querySelector("main").replaceChildren(message);
    return;
  }
  document.getElementById("brand-name").textContent = state.city.name;
  document.title = state.city.branding?.displayName?.[LANG] ||
                   `${state.city.name} — Città Nostr`;

  const demo = Array.isArray(state.city.demoEvents);
  const testnet = state.city.lightningNetwork === "testnet";
  if (testnet) {
    document.querySelector(".demo-label").textContent = "Testnet";
    document.querySelector(".demo-intro p").dataset.i18n = "testnet_hint";
  }
  const switcher = document.getElementById("mode-switch");
  if (demo || CITY_ID === "bari") {
    switcher.hidden = false;
    switcher.href = demo ? "/?city=bari" : "/";
    switcher.dataset.i18n = demo ? "live" : "demo";
  }
  document.querySelector(".demo-label").hidden = !demo && !testnet;
  document.querySelector(".demo-intro").hidden = !demo;
  document.getElementById("relay-status").hidden = demo;
  document.getElementById("wallet-note").dataset.i18n = testnet ? "testnet_hint" :
    demo ? "demo_wallet" : state.city.lightningNetwork === "practice" ? "fake_mint" : "live_wallet";
  applyStaticI18n();

  const wide = matchMedia("(min-width: 801px)").matches;
  document.getElementById("access-panel").open = wide;
  document.getElementById("category-panel").open = wide && !demo;
  buildA11yFilters();
  initScrubber();
  initLangToggle();
  initPlaceFilters();
  if (window.isSecureContext) initWallet(demo && !testnet);   // else events only, no wallet
  loadMap();
  connectRelays();
  if (!demo) initPublisher();
  if (demo && (state.pool.rejected || !state.nodes.size)) {
    document.querySelector(".demo-intro p").dataset.i18n = "demo_incomplete";
    applyStaticI18n();
  }
  render();
}

// --------------------------------------------------------------- map

// Keep the event list usable while the optional map assets load.
async function loadMap() {
  // The hashes stop an altered copy from running next to the wallet.
  const base = "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl";
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = base + ".css";
  css.integrity = "sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V";
  const script = document.createElement("script");
  script.src = base + ".js";
  script.integrity = "sha384-SYKAG6cglRMN0RVvhNeBY0r3FYKNOJtznwA0v7B5Vp9tr31xAHsZC0DqkQ/pZDmj";
  css.crossOrigin = script.crossOrigin = "anonymous";
  const layout = document.querySelector(".layout");
  const status = document.getElementById("map-status");
  try {
    await Promise.all([css, script].map(asset => new Promise((resolve, reject) => {
      asset.onload = resolve;
      asset.onerror = reject;
      document.head.append(asset);
    })));
    layout.classList.remove("list-only");
    initMap();
  } catch (error) {
    console.warn("MapLibre unavailable", error);
    layout.classList.add("list-only");
    status.dataset.i18n = "map_error";
    status.textContent = t("map_error");
    return;
  }
  render();
}

function initMap() {
  const c = state.city;
  const map = new maplibregl.Map({
    container: "map",
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenStreetMap contributors",
        },
      },
      layers: [{ id: "osm", type: "raster", source: "osm" }],
    },
    center: [c.mapCenter.lng, c.mapCenter.lat],
    zoom: c.mapZoom || 13,
  });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  state.map = map;
}

// --------------------------------------------------------------- relays

function connectRelays() {
  const statusEl = document.getElementById("relay-status");
  state.pool = new RelayPool(
    state.city.relays,
    onIncoming,
    n => {
      statusEl.textContent = `● ${n}/${state.city.relays.length}`;
      statusEl.classList.toggle("ok", n > 0);
    },
  );
  if (state.city.demoEvents) {
    state.city.demoEvents.forEach(ev => state.pool.ingest(ev, "/api/home"));
    return;
  }
  const filter = (kinds, authors) => ({
    kinds, "#t": [state.city.communityTag], limit: 500,
    ...(authors?.length ? { authors } : {}),
  });
  state.pool.subscribe([
    filter(CALENDAR_KINDS, state.city.trustedPublishers),
    filter([PLACE_KIND], trustedPlacesList()),
  ]);
  // If the allow-lists are populated we know whose profiles to fetch now;
  // otherwise authors are discovered from incoming events (see _wantProfile).
  const known = [...new Set([...(state.city.trustedPublishers || []),
                             ...trustedPlacesList()])];
  known.forEach(key => _profileWanted.add(key));
  if (known.length) state.pool.requestProfiles(known);
}

// ----------------------------------------------------- incoming routing

const _profileWanted = new Set();
let _profileTimer = null;

function _wantProfile(pubkey) {
  if (state.city.demoEvents || state.profiles.has(pubkey) || _profileWanted.has(pubkey)) return;
  _profileWanted.add(pubkey);
  clearTimeout(_profileTimer);
  _profileTimer = setTimeout(
    () => state.pool.requestProfiles([..._profileWanted]), 400);
}

function onIncoming({ type, node }) {
  if (type === "event") onEventNode(node);
  else if (type === "place") onPlaceNode(node);
  else if (type === "profile") onProfileNode(node);
}

function trustedPlacesList() {
  // trustedMerchants is the pre-v0.5 name; read both
  return state.city.trustedPlaces || state.city.trustedMerchants || [];
}

// Independent clients must choose the same version even if different
// relays deliver competing updates from the same second in reverse order.
function supersedes(node, prev) {
  return !prev || node.createdAt > prev.createdAt ||
    (node.createdAt === prev.createdAt && node.id < prev.id);
}

function onPlaceNode(node) {
  const trusted = trustedPlacesList();
  if (trusted.length && !trusted.includes(node.pubkey)) return;
  const key = `${node.kind}:${node.pubkey}:${node.d}`;
  const prev = state.places.get(key);
  if (!supersedes(node, prev)) return;
  state.places.set(key, node);
  _wantProfile(node.pubkey);
  queueRender();
}

function onProfileNode(node) {
  const prev = state.profiles.get(node.pubkey);
  if (!supersedes(node, prev)) return;
  state.profiles.set(node.pubkey, node);
  queueRender();
}

function publisherName(pubkey) {
  const p = state.profiles.get(pubkey);
  return p && p.name ? p.name : null;
}

function isTrustedPublisher(pubkey) {
  const t = state.city.trustedPublishers;
  return Array.isArray(t) && t.includes(pubkey);
}

let renderQueued = false;

function onEventNode(node) {
  // Allow-list: if the city profile names trusted publishers, only their
  // events are shown. Empty/missing list = open mode (bootstrap).
  const trusted = state.city.trustedPublishers;
  if (Array.isArray(trusted) && trusted.length &&
      !trusted.includes(node.pubkey)) return;

  const key = eventKey(node);
  const prev = state.nodes.get(key);
  if (!supersedes(node, prev)) return; // older version
  state.nodes.set(key, node);
  _wantProfile(node.pubkey);
  queueRender();
}

function queueRender() {
  if (renderQueued) return;      // batch bursts of incoming events
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

// --------------------------------------------------------------- filters

function buildA11yFilters() {
  const box = document.getElementById("a11y-filters");
  box.innerHTML = "";
  for (const value of A11Y_VOCAB) {
    const label = document.createElement("label");
    label.className = "a11y-check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = state.a11y.has(value);
    input.addEventListener("change", () => {
      input.checked ? state.a11y.add(value) : state.a11y.delete(value);
      render();
    });
    label.append(input, document.createTextNode(tA11y(value)));
    box.append(label);
  }
}

function buildCategoryChips(visibleNodes) {
  const box = document.getElementById("category-chips");
  const focused = box.contains(document.activeElement) ? document.activeElement.textContent : null;
  const cats = new Set();
  for (const n of visibleNodes)
    n.cats.forEach(c => { if (c !== state.city.communityTag) cats.add(c); });
  if (state.cat) cats.add(state.cat);   // keep active chip even if it empties
  box.innerHTML = "";
  for (const cat of [...cats].sort()) {
    const b = document.createElement("button");
    b.className = "chip" + (state.cat === cat ? " active" : "");
    b.textContent = cat;
    b.setAttribute("aria-pressed", state.cat === cat);
    b.addEventListener("click", () => {
      state.cat = state.cat === cat ? null : cat;
      render();
    });
    box.append(b);
    if (focused === cat) b.focus({ preventScroll: true });
  }
}

function initScrubber() {
  const range = document.getElementById("time-range");
  range.value = state.windowDays;
  range.addEventListener("input", () => {
    state.windowDays = parseInt(range.value, 10);
    updateReadout();
    render();
  });
  updateReadout();
}

function updateReadout() {
  document.getElementById("time-readout").textContent =
    state.windowDays >= ALL_DAYS ? t("all_dates") : t("within_days")(state.windowDays);
}

const PLACE_GLYPHS = { venue: "\u{1F3AD}", merchant: "\u{1F6CD}\uFE0F",
  food: "\u{1F37D}\uFE0F", transport: "\u{1F68D}", worship: "\u26EA",
  poi: "\u{1F3DB}\uFE0F", info: "\u2139\uFE0F" };

function initPlaceFilters() {
  const only = document.getElementById("ecash-only-toggle");
  only.checked = state.ecashOnly;
  only.addEventListener("change", () => {
    state.ecashOnly = only.checked;
    render();
  });
  buildPlaceTypeFilters();
}

function buildPlaceTypeFilters() {
  const box = document.getElementById("place-type-filters");
  const counts = {};
  for (const pNode of state.places.values()) {
    counts[pNode.placeType] = (counts[pNode.placeType] || 0) + 1;
  }
  box.innerHTML = "";
  for (const type of PLACE_TYPES) {
    const label = document.createElement("label");
    label.className = "a11y-check place-check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = state.placeTypes.has(type);
    input.addEventListener("change", () => {
      input.checked ? state.placeTypes.add(type)
                    : state.placeTypes.delete(type);
      render();
    });
    const text = document.createElement("span");
    text.textContent = `${PLACE_GLYPHS[type]} ${tPlace(type)}`;
    const count = document.createElement("span");
    count.className = "type-count";
    count.textContent = counts[type] || 0;
    label.append(input, text, count);
    box.append(label);
  }
  document.getElementById("places-empty").hidden = state.places.size > 0;
}

function initWallet(demo) {
  if (demo) {
    state.demoMint = new DemoMint();
    state.wallet = new CashuWallet(state.city.mints,
      { request: state.demoMint.request, store: memoryStore() });
  } else {
    state.wallet = new CashuWallet(state.city.mints, { network: state.city.lightningNetwork });
  }
  const modal = document.getElementById("wallet-modal");
  const open = document.getElementById("wallet-open");
  open.disabled = false;
  open.addEventListener("click", () => {
    modal.showModal();
    refreshWallet();
    settleWallet();
  });
  document.getElementById("wallet-close").addEventListener("click",
    () => modal.close());
  details.querySelector(".show-ticket").addEventListener("click", () => {
    details.close();
    open.click();
  });
  settleWallet();

  walletAction("wallet-receive-btn", "wallet-receive-result", async out => {
    const input = document.getElementById("wallet-token-input");
    const { amount, memo } = await state.wallet.receive(input.value);
    input.value = "";
    out.textContent = t("received")(amount) + (memo ? ` · "${memo}"` : "");
  });

  walletAction("wallet-send-btn", "wallet-send-result", async out => {
    const amount = document.getElementById("wallet-send-amount").valueAsNumber;
    const { token } = await state.wallet.send(amount);
    out.replaceChildren(`${amount} sat — ${t("wallet_send_done")}`, tokenBox(token));
  });

  walletAction("cash-out-btn", "cash-out-result", async out => {
    const input = document.getElementById("cash-out-invoice");
    const paid = await state.wallet.cashOut(input.value);
    input.value = "";
    out.textContent = paid ? t("cashed_out")(paid.amount) : t("payment_pending");
  });
  const practice = document.getElementById("practice-invoice");
  practice.hidden = !demo;
  practice.addEventListener("click", () => {
    // The practice mint reserves 2 sat for the pretend routing fee.
    const amount = Math.max(1, state.wallet.balance().amount - 2);
    document.getElementById("cash-out-invoice").value = state.demoMint.invoice(amount);
  });
}

/** Run a wallet operation from a button and report how it went. */
function walletAction(button, output, action) {
  const btn = document.getElementById(button);
  btn.addEventListener("click", () => attempt(btn, document.getElementById(output), action));
}

async function attempt(btn, out, action) {
  btn.disabled = true;
  out.textContent = "…";
  out.className = "wallet-msg";
  try {
    await action(out);
    out.className = "wallet-msg ok";
  } catch (error) {
    out.textContent = explain(error);
    out.className = "wallet-msg err";
  }
  btn.disabled = false;
  refreshWallet();
}

function explain(error) {
  if (error instanceof cashuts.NetworkError) return t("mint_silent");
  if (alreadySpent(error)) return t("already_used");
  return error.message;
}

/** Finish what an earlier visit left open, then show what is still open. */
async function settleWallet() {
  const problems = await state.wallet.resume();
  const waiting = state.wallet.jobs().filter(job => job.kind !== "ticket");
  document.getElementById("wallet-jobs").textContent =
    [...new Set(problems.map(explain)), ...(waiting.length ? [t("jobs_waiting")] : [])].join(" ");
  refreshWallet();
}

function tokenBox(token) {
  const box = document.createElement("textarea");
  box.readOnly = true;
  box.rows = 2;
  box.value = token;
  box.addEventListener("focus", () => box.select());
  return box;
}

function showQr(box, text, mode) {
  const code = qrcode(0, "L");
  code.addData(text, mode);
  code.make();
  box.innerHTML = code.createSvgTag({ scalable: true, margin: 4 });
}

function renderTickets() {
  const box = document.getElementById("wallet-tickets");
  const tickets = state.wallet.tickets();
  document.getElementById("wallet-tickets-section").hidden = !tickets.length;
  const shown = new Map([...box.children].map(li => [li.dataset.token, li]));
  box.replaceChildren(...tickets.toReversed().map(ticket =>
    shown.get(ticket.token) || ticketItem(ticket)));
  for (const li of box.children) {
    const ticket = tickets.find(tk => tk.token === li.dataset.token);
    li.classList.toggle("used", Boolean(ticket.used));
    li.querySelector(".ticket-head").textContent = `\u{1F39F}\uFE0F ${ticket.title} — ` +
      cityTime(ticket.start, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) +
      ` · ${ticket.amount} ${ticket.unit}` + (ticket.used ? ` · ${t("ticket_used")}` : "");
    li.querySelector(".ticket-hint").textContent = t("ticket_token_hint");
    li.querySelector(".redeem-btn").textContent = t(state.demoMint ? "try_door" : "redeem_ticket");
  }
}

function ticketItem(ticket) {
  const li = document.createElement("li");
  li.className = "ticket-item";
  li.dataset.token = ticket.token;
  const [head, hint, qr, out] = ["ticket-head", "ticket-hint", "qr", "wallet-msg"].map(name => {
    const div = document.createElement("div");
    div.className = name;
    return div;
  });
  showQr(qr, ticket.token, "Byte");
  out.setAttribute("role", "status");
  const redeem = document.createElement("button");
  redeem.className = "primary redeem-btn";
  // At the door the organiser redeems the same token, which works only once.
  redeem.addEventListener("click", () => attempt(redeem, out, async () => {
    const { amount } = await state.wallet.receive(ticket.token);
    out.textContent = t(state.demoMint ? "door_accepted" : "received")(amount);
  }));
  li.append(head, qr, hint, tokenBox(ticket.token), redeem, out);
  return li;
}

function renderPendingTokens() {
  const box = document.getElementById("wallet-pending");
  const pending = state.wallet.pending();
  document.getElementById("wallet-pending-section").hidden = !pending.length;
  box.replaceChildren(...pending.map(token => {
    const li = document.createElement("li");
    li.className = "ticket-item";
    const btn = document.createElement("button");
    btn.textContent = t("wallet_redeem_now");
    const out = document.getElementById("wallet-pending-result");
    btn.addEventListener("click", () => attempt(btn, out, async () => {
      out.textContent = t("received")((await state.wallet.receive(token)).amount);
    }));
    li.append(tokenBox(token), btn);
    return li;
  }));
}

function refreshWallet() {
  if (!document.getElementById("wallet-modal").open) return;
  const { amount, perMint } = state.wallet.balance();
  document.getElementById("wallet-balance").textContent = `${amount} sat`;
  document.getElementById("wallet-balance-note").textContent =
    perMint.map(m => `${m.amount} sat @ ${m.mint}`).join(" · ") || t("wallet_empty");
  renderTickets();
  renderPendingTokens();
  renderMints();
}

async function renderMints() {
  const list = document.getElementById("wallet-mints");
  const infos = await state.wallet.mintInfo();
  if (!infos.length) list.textContent = t("wallet_no_mints");
  else list.replaceChildren(...infos.map(m => {
    const li = document.createElement("li");
    li.className = "mint-item " + (m.ok ? "ok" : "err");
    const dot = document.createElement("span");
    dot.className = "mint-dot";
    const label = document.createElement("span");
    label.textContent = m.ok ? [`${m.name} ${m.version}`, m.notice].filter(Boolean).join(" · ")
                             : `${m.url} — offline`;
    li.append(dot, label);
    return li;
  }));
}

function initLangToggle() {
  document.getElementById("lang-toggle").addEventListener("click", () => {
    LANG = LANG === "it" ? "en" : "it";
    applyStaticI18n();
    buildA11yFilters();
    updateReadout();
    render();
  });
}

// --------------------------------------------------------------- selection

function passesFilters(n, now, ignoreCat = false) {
  const ends = n.end ?? (n.start + GRACE);
  if (ends < now) return false;                              // already over
  if (state.windowDays < ALL_DAYS &&
      n.start > now + state.windowDays * 86400) return false; // outside window
  for (const need of state.a11y)
    if (!n.a11y.includes(need)) return false;                 // AND semantics
  if (!ignoreCat && state.cat && !n.cats.includes(state.cat)) return false;
  return true;
}

// --------------------------------------------------------------- render

function render() {
  const now = Math.floor(Date.now() / 1000);
  // chips reflect everything passing the time + a11y filters (category ignored)
  const inWindow = [...state.nodes.values()]
    .filter(n => passesFilters(n, now, true));
  const visible = [...state.nodes.values()]
    .filter(n => passesFilters(n, now))
    .sort((a, b) => a.start - b.start);

  document.getElementById("access-count").textContent = state.a11y.size || "";
  document.getElementById("active-category").textContent = state.cat || "";
  buildCategoryChips(inWindow);
  renderList(visible);
  if (state.map) {
    renderMarkers(visible);
    const placesShown = renderPlaceMarkers();
    buildPlaceTypeFilters();
    document.getElementById("place-count").textContent =
      `${placesShown}/${state.places.size}`;
  }
  if (details.open) refreshEventDetails();

  document.getElementById("event-count").textContent = visible.length;
  document.getElementById("empty-state").hidden = visible.length > 0;
}

function renderList(nodes) {
  const list = document.getElementById("event-list");
  const tpl = document.getElementById("event-item-tpl");
  // Keep the initiating button connected so closing the dialog restores focus
  // even when a relay delivers a new event or publisher profile.
  const previous = new Map([...list.children].map(li => [li.dataset.key, li]));
  let next = list.firstElementChild;
  for (const n of nodes) {
    const key = eventKey(n);
    let li = previous.get(key);
    if (!li) {
      li = tpl.content.firstElementChild.cloneNode(true);
      li.dataset.key = key;
      li.querySelector("button").addEventListener("click", () => openEvent(key));
    }
    previous.delete(key);
    if (li !== next) list.insertBefore(li, next);
    next = li.nextElementSibling;
    li.querySelector(".event-when").textContent = whenLabel(n.start);
    li.querySelector(".event-title").textContent = n.title;
    const org = publisherName(n.pubkey);
    li.querySelector(".event-venue").textContent =
      (n.location || "") +
      (org ? ` — ${org}${isTrustedPublisher(n.pubkey) ? " ✓" : ""}` : "");
    const badges = li.querySelector(".event-badges");
    badges.replaceChildren();
    if (n.price) {
      badges.append(badge(`\u{1F39F}\uFE0F ${n.price.amount} ${n.price.unit}`, "ecash"));
    }
    n.a11y.forEach(v => badges.append(badge(tA11y(v))));
    n.cats.filter(c => c !== state.city.communityTag)
      .forEach(c => badges.append(badge(c, "cat")));
  }
  for (const li of previous.values()) li.remove();
}

function badge(text, extra = "") {
  const s = document.createElement("span");
  s.className = ("badge " + extra).trim();
  s.textContent = text;
  return s;
}

function whenLabel(start) {
  const days = (cityDay(start) - cityDay(Date.now() / 1000)) / 86400000;
  const time = cityTime(start, { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return `${t("today")}\n${time}`;
  if (days === 1) return `${t("tomorrow")}\n${time}`;
  return `${cityTime(start, { weekday: "short", day: "numeric" })}\n${time}`;
}

/** Dates and times are the city's own, wherever the visitor is. */
function cityTime(seconds, format) {
  return new Date(seconds * 1000).toLocaleString(LANG === "it" ? "it-IT" : "en-GB",
    { timeZone: state.city.timezone, ...format });
}

function cityDay(seconds) {
  return Date.parse(new Date(seconds * 1000)
    .toLocaleDateString("en-CA", { timeZone: state.city.timezone }));
}

function eventKey(n) {
  return `${n.kind}:${n.pubkey}:${n.d}`;
}

function renderMarkers(nodes) {
  const wanted = new Set();
  for (const n of nodes) {
    if (n.lat == null || n.lng == null) continue;
    const key = eventKey(n);
    wanted.add(key);
    let marker = state.markers.get(key);
    if (!marker) {
      const button = document.createElement("button");
      button.className = "marker";
      button.setAttribute("aria-haspopup", "dialog");
      button.addEventListener("click", () => openEvent(key));
      marker = new maplibregl.Marker({ element: button })
        .setLngLat([n.lng, n.lat])
        .addTo(state.map);
      state.markers.set(key, marker);
    } else {
      if (marker.getElement().dataset.eventId === n.id) continue;
      marker.setLngLat([n.lng, n.lat]);
    }
    const el = marker.getElement();
    el.dataset.eventId = n.id;
    el.setAttribute("aria-label", n.title);
    el.classList.toggle("a11y", n.a11y.length > 0);
  }
  for (const [key, marker] of state.markers) {
    if (!wanted.has(key)) { marker.remove(); state.markers.delete(key); }
  }
}

const details = document.getElementById("event-details");
const purchases = new Map();  // event key -> purchase status for this page

function openEvent(key) {
  const n = state.nodes.get(key);
  if (state.map && n.lat != null && n.lng != null) {
    state.map.flyTo({ center: [n.lng, n.lat], zoom: 15.5 });
  }
  details.dataset.key = key;
  resumeInvoice(n);
  refreshEventDetails();
  details.showModal();
  watchInvoice(key);
}

function refreshEventDetails() {
  const n = state.nodes.get(details.dataset.key);
  document.getElementById("event-title").textContent = n.title;
  details.querySelector(".popup-meta").textContent =
    cityTime(n.start, { weekday: "short", day: "numeric", month: "short",
                        hour: "2-digit", minute: "2-digit" }) +
    (n.location ? " · " + n.location : "");
  details.querySelector(".popup-desc").textContent = n.description;
  details.querySelector(".event-badges").replaceChildren(
    ...n.a11y.map(v => badge(tA11y(v))));
  const org = publisherName(n.pubkey);
  const pub = details.querySelector(".popup-publisher");
  pub.hidden = !org;
  pub.textContent = `${t("published_by")} ${org}${isTrustedPublisher(n.pubkey) ? " ✓" : ""}`;
  pub.title = isTrustedPublisher(n.pubkey) ? t("trusted_publisher") : "";

  refreshPurchase(n);
}

function refreshPurchase(n) {
  const key = eventKey(n);
  const old = purchases.get(key);
  if (old?.status === "invoice" &&
      (old.job.amount !== n.price?.amount || n.price?.unit !== "sat")) {
    // Remove the obsolete QR. Keep the saved quote for recovery if already paid.
    purchases.set(key, { status: "error", message: t("changed_price") });
  }
  const { status, job, message } = purchases.get(key) || {};
  const btn = details.querySelector(".buy-btn");
  const fromBalance = details.querySelector(".balance-btn");
  const msg = details.querySelector(".wallet-msg");
  const canBuy = Boolean(n.price) && (!status || status === "error");
  details.querySelector(".show-ticket").hidden = status !== "done";
  btn.hidden = !canBuy && status !== "pending";
  btn.disabled = !canBuy || !state.wallet;
  fromBalance.hidden = !canBuy || !state.wallet ||
    state.wallet.balance().perMint.every(m => m.amount < n.price.amount);
  if (n.price) {
    btn.textContent = `🎟️ ${t("buy_ticket")} — ${n.price.amount} ${n.price.unit}`;
    btn.onclick = () => buyTicket(n, () => state.wallet.requestTicket(n));
    fromBalance.textContent = t("pay_balance");
    fromBalance.onclick = () => buyTicket(n, () => state.wallet.send(n.price.amount, n));
  }

  const box = details.querySelector(".invoice");
  box.hidden = status !== "invoice";
  if (status === "invoice" && box.dataset.job !== job.id) {
    box.dataset.job = job.id;
    showQr(box.querySelector(".qr"), job.request.toUpperCase(), "Alphanumeric");
    box.querySelector(".open-lightning").href = `lightning:${job.request}`;
    box.querySelector(".copy-invoice").onclick = async event => {
      const copy = event.currentTarget;
      await navigator.clipboard.writeText(job.request);
      copy.textContent = t("copied");
    };
    box.querySelector(".practice-pay").onclick = () => state.demoMint.pay(job.quote);
  }
  if (status === "invoice") {
    const network = state.city.lightningNetwork;
    const practice = network === "practice";
    box.querySelector(".invoice-text").textContent =
      t(practice ? "invoice_demo" : "invoice_live")(job.amount);
    box.querySelector(".practice-pay").hidden = !state.demoMint;
    box.querySelector(".open-lightning").hidden = practice;
    const warning = network === "testnet" ? t("testnet_hint") :
      !state.demoMint && practice ? t("fake_mint") : "";
    box.querySelector(".mint-notice").textContent = [warning, job.notice].filter(Boolean).join(" ");
  }

  msg.className = "wallet-msg" + ({ done: " ok", error: " err" }[status] || "");
  msg.textContent = { pending: "…", invoice: message || t("invoice_waiting"),
                      done: t("ticket_bought"), error: message }[status] || "";
  if (n.price && !state.wallet) msg.textContent = t("secure_required");
}

function setPurchase(key, purchase) {
  purchases.set(key, purchase);
  if (details.open && details.dataset.key === key) refreshEventDetails();
}

/** `pay` gives either a Lightning invoice to wait for or the finished ticket. */
async function buyTicket(n, pay) {
  const key = eventKey(n);
  if (state.nodes.get(key) !== n) return refreshEventDetails();
  setPurchase(key, { status: "pending" });
  try {
    const job = await pay();
    if (!job.request) return setPurchase(key, { status: "done" });
    setPurchase(key, { status: "invoice", job });
    watchInvoice(key);
  } catch (error) {
    setPurchase(key, { status: "error", message: explain(error) });
  }
}

/** Offer an invoice from an earlier visit again rather than a second one. */
function resumeInvoice(n) {
  const key = eventKey(n);
  if (!n.price || !state.wallet || purchases.has(key)) return;
  const job = state.wallet.openInvoice(key, n.price.amount);
  if (job) purchases.set(key, { status: "invoice", job });
}

/** Ask the mint about an invoice for as long as the buyer is looking at it. */
async function watchInvoice(key) {
  const purchase = purchases.get(key);
  if (purchase?.status !== "invoice" || purchase.watched) return;
  purchase.watched = true;
  const { job } = purchase;
  while (details.open && details.dataset.key === key && purchases.get(key) === purchase) {
    try {
      await state.wallet.run(job.id);
      purchase.message = null;
    } catch (error) {
      purchase.message = explain(error);
    }
    if (purchases.get(key) !== purchase) break;
    if (state.wallet.tickets().some(ticket => ticket.id === job.id)) {
      setPurchase(key, { status: "done" });
    } else if (!purchase.message && state.wallet.expired(job)) {
      setPurchase(key, { status: "error", message: t("invoice_expired") });
    } else {
      if (details.dataset.key === key) refreshEventDetails();
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  purchase.watched = false;
}

function renderPlaceMarkers() {
  const wanted = new Set();
  let visibleCount = 0;
  for (const [key, m] of state.places) {
    if (m.lat == null || m.lng == null) continue;
    if (!state.placeTypes.has(m.placeType)) continue;
    if (state.ecashOnly && !m.acceptsEcash) continue;
    visibleCount++;
    wanted.add(key);
    const old = state.placeMarkers.get(key);
    if (old?.getElement().dataset.version === m.id + LANG) continue;
    if (old) old.remove();
    const el = document.createElement("div");
    el.dataset.version = m.id + LANG;
    el.className = "marker place" + (m.acceptsEcash ? " ecash" : "");
    el.textContent = PLACE_GLYPHS[m.placeType] || PLACE_GLYPHS.poi;
    el.setAttribute("role", "button");

    const popup = new maplibregl.Popup({ offset: 16 })
      .setDOMContent(placePopupContent(m));
    const marker = new maplibregl.Marker({ element: el })
      .setLngLat([m.lng, m.lat])
      .setPopup(popup)
      .addTo(state.map);
    el.setAttribute("aria-label", `${tPlace(m.placeType)}: ${m.name}`);
    state.placeMarkers.set(key, marker);
  }
  for (const [key, marker] of state.placeMarkers) {
    if (!wanted.has(key)) { marker.remove(); state.placeMarkers.delete(key); }
  }
  return visibleCount;
}

function placePopupContent(m) {
  const box = document.createElement("div");
  const title = document.createElement("div");
  title.className = "popup-title";
  title.textContent = m.name;
  const meta = document.createElement("div");
  meta.className = "popup-meta";
  meta.textContent = m.address || "";
  const desc = document.createElement("div");
  desc.className = "popup-desc";
  desc.textContent = m.description;
  const badges = document.createElement("div");
  badges.className = "event-badges";
  badges.append(badge(`${PLACE_GLYPHS[m.placeType]} ${tPlace(m.placeType)}`, "cat"));
  if (m.acceptsEcash) badges.append(badge(t("accepts_ecash"), "ecash"));
  else badges.append(badge(t("no_ecash"), "muted"));
  m.cats.filter(c => c !== state.city.communityTag)
    .forEach(c => badges.append(badge(c, "cat")));
  box.append(title, meta, desc, badges);
  if (m.mints.length) {
    const mints = document.createElement("div");
    mints.className = "popup-publisher";
    mints.textContent = "mint: " + m.mints.join(", ");
    box.append(mints);
  }
  return box;
}

boot();

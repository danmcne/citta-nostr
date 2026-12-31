// Publish from the visitor's NIP-07 signer. Private keys never enter this form.
"use strict";

function geohashEncode(lat, lng) {
  const limits = [[-180, 180], [-90, 90]];
  const point = [lng, lat];
  let hash = "", bits = 0;
  for (let i = 0; i < 45; i++) {
    const range = limits[i % 2];
    const mid = (range[0] + range[1]) / 2;
    const high = point[i % 2] >= mid;
    range[high ? 0 : 1] = mid;
    bits = bits * 2 + Number(high);
    if (i % 5 === 4) {
      hash += GH32[bits];
      bits = 0;
    }
  }
  return hash;
}

function localDate(seconds) {
  if (seconds == null) return "";
  const date = new Date(seconds * 1000);
  return new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function listingTemplate(fields, kind, d, previous) {
  const tags = [["d", d], ["title", fields.heading.value.trim()],
    ["location", fields.venue.value.trim()], ["t", state.city.communityTag]];
  const categories = fields.categories.value.split(",").map(v => v.trim()).filter(Boolean);
  for (const cat of new Set(categories)) {
    if (cat !== state.city.communityTag) tags.push(["t", cat]);
  }
  const { lat, lng } = fields;
  if (lat.value || lng.value || kind === PLACE_KIND) {
    if (!lat.value || !lng.value) throw new Error(t("need_point"));
    tags.push(["g", geohashEncode(lat.valueAsNumber, lng.valueAsNumber)]);
  }
  if (kind === PLACE_KIND) {
    tags.push(["type", fields.placeType.value]);
    if (fields.ecash.checked) {
      const mints = previous?.mints?.length ? previous.mints : state.city.mints;
      if (!mints?.length) throw new Error(t("wallet_no_mints"));
      for (const mint of mints) tags.push(["ecash", mint]);
    }
  } else {
    const start = Date.parse(fields.start.value) / 1000;
    const end = fields.end.value && Date.parse(fields.end.value) / 1000;
    if (!Number.isSafeInteger(start) || (fields.end.value && !(end > start)) ||
        !localDate(start).startsWith(fields.start.value) ||
        (end && !localDate(end).startsWith(fields.end.value)))
      throw new Error(t("invalid_times"));
    tags.push(["start", String(start)], ["start_tzid", Intl.DateTimeFormat().resolvedOptions().timeZone]);
    if (end) tags.push(["end", String(end)]);
    tags.push(["D", String(Math.floor(start / 86400))]);
    if (fields.price.value) {
      if (!state.city.mints?.length) throw new Error(t("wallet_no_mints"));
      if (!Number.isSafeInteger(fields.price.valueAsNumber)) throw new Error(t("bad_amount"));
      tags.push(["price", String(fields.price.valueAsNumber), "sat"]);
    }
    for (const input of fields.access) if (input.checked) tags.push(["a11y", input.value]);
  }
  // Carry metadata the editor does not own (images, links, participants).
  const edited = new Set(["d", "title", "location", "t", "g", "type", "ecash",
    "start", "end", "start_tzid", "end_tzid", "D", "price", "a11y"]);
  for (const tag of previous?.tags || []) {
    if (!edited.has(tag[0]) || (tag[0] === "a11y" && !A11Y_VOCAB.has(tag[1]))) tags.push(tag);
  }
  return { kind, created_at: Math.max(nowSeconds(), (previous?.createdAt || 0) + 1),
           content: fields.description.value, tags };
}

function initPublisher() {
  const dialog = document.getElementById("publisher");
  const form = document.getElementById("listing");
  const fields = form.elements;
  const selector = fields.listing;
  const connect = document.getElementById("connect-signer");
  const open = document.getElementById("publish-open");
  const out = document.getElementById("publish-result");
  const centre = document.getElementById("use-centre");
  const group = form.querySelector("fieldset");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const events = document.getElementById("event-fields");
  const places = document.getElementById("place-fields");
  let pubkey, previous, kind, d, signed;
  open.hidden = false;
  open.onclick = () => {
    centre.hidden = !state.map;
    for (const input of fields.access) input.nextSibling.textContent = tA11y(input.value);
    for (const option of fields.placeType.options) option.textContent = tPlace(option.value);
    dialog.showModal();
  };
  centre.onclick = () => {
    const point = state.map.getCenter();
    fields.lat.value = point.lat.toFixed(6);
    fields.lng.value = point.wrap().lng.toFixed(6);
    signed = null;
  };
  for (const value of A11Y_VOCAB) {
    const label = document.createElement("label");
    label.className = "a11y-check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "access";
    input.value = value;
    label.append(input, document.createTextNode(tA11y(value)));
    form.querySelector(".a11y-filters").append(label);
  }

  const find = key => state.nodes.get(key) || state.places.get(key);
  function choose() {
    previous = find(selector.value);
    kind = previous?.kind || Number(selector.value);
    d = previous?.d || crypto.randomUUID();
    signed = null;
    out.textContent = "";
    events.hidden = events.disabled = kind === PLACE_KIND;
    places.hidden = places.disabled = kind !== PLACE_KIND;
    fields.lat.required = fields.lng.required = kind === PLACE_KIND;
    fields.heading.value = previous?.title || previous?.name || "";
    fields.venue.value = previous?.location || previous?.address || "";
    fields.lat.value = previous?.lat ?? "";
    fields.lng.value = previous?.lng ?? "";
    fields.start.value = localDate(previous?.start);
    fields.end.value = localDate(previous?.end);
    fields.price.value = previous?.price?.amount ?? "";
    fields.placeType.value = previous?.placeType || "venue";
    fields.ecash.checked = Boolean(previous?.acceptsEcash);
    fields.description.value = previous?.description || "";
    fields.categories.value = (previous?.cats || []).filter(c => c !== state.city.communityTag).join(", ");
    for (const input of fields.access) input.checked = !!previous?.a11y?.includes(input.value);
  }
  selector.onchange = choose;
  form.oninput = () => { signed = null; out.textContent = ""; };
  connect.onclick = async () => {
    connect.disabled = true;
    try {
      if (!window.isSecureContext || !window.nostr?.getPublicKey || !window.nostr.signEvent)
        throw new Error(t("need_signer"));
      pubkey = await window.nostr.getPublicKey();
      const allowed = keys => !keys?.length || keys.includes(pubkey);
      selector.replaceChildren();
      if (allowed(state.city.trustedPublishers)) selector.add(new Option(t("new_event"), "31923"));
      if (allowed(trustedPlacesList())) selector.add(new Option(t("new_place"), String(PLACE_KIND)));
      if (!selector.length) throw new Error(t("not_authorized") + " " + pubkey);
      for (const n of [...state.nodes.values(), ...state.places.values()]) {
        if (n.pubkey === pubkey && [31923, PLACE_KIND].includes(n.kind) &&
            (!n.price || n.price.unit === "sat"))
          selector.add(new Option(t("edit") + " · " + (n.title || n.name), eventKey(n)));
      }
      fields.placeType.replaceChildren(...PLACE_TYPES.map(type => new Option(tPlace(type), type)));
      document.getElementById("publisher-timezone").textContent = t("device_time") + " · " + zone;
      document.getElementById("publish-target").textContent =
        pubkey + "\n" + state.city.relays.join(", ");
      choose();
      form.hidden = false;
      connect.hidden = true;
    } catch (error) {
      out.textContent = error.message;
    } finally { connect.disabled = false; }
  };

  form.onsubmit = async e => {
    e.preventDefault();
    group.disabled = true;
    out.textContent = "…";
    out.className = "wallet-msg";
    try {
      if (![...state.pool.sockets.values()].some(ws => ws.readyState === WebSocket.OPEN))
        throw new Error(t("disconnected"));
      const current = () => find(`${kind}:${pubkey}:${d}`);
      if (current() !== previous && current()?.id !== signed?.id) throw new Error(t("outdated"));
      if (!signed) {
        const template = listingTemplate(fields, kind, d, previous);
        const expected = NostrTools.getEventHash({ ...template, pubkey });
        const { id, pubkey: author, sig, created_at, kind: type, tags, content } =
          await window.nostr.signEvent(template);
        const ev = { id, pubkey: author, sig, created_at, kind: type, tags, content };
        if (id !== expected || !NostrTools.verifyEvent(ev)) throw new Error(t("signer_mismatch"));
        if (current() !== previous) throw new Error(t("outdated"));
        signed = ev;
      }
      const receipts = await state.pool.publish(signed);
      const accepted = receipts.filter(r => r.ok).length;
      const problems = receipts.filter(r => !r.ok).map(r => r.url + " · " + r.reason);
      out.className = "wallet-msg " + (accepted ? "ok" : "err");
      out.textContent = [t("acknowledged")(accepted, receipts.length), ...problems].join("\n");
      if (accepted) {
        form.hidden = true;
        connect.hidden = false;
      }
    } catch (error) {
      out.className = "wallet-msg err";
      out.textContent = error.message;
    } finally { group.disabled = false; }
  };
}

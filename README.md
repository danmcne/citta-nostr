# città nostr — v0.7

A city guide to **cultural events with first-class accessibility data**, built
on Nostr, with tickets paid over Lightning. Bari is the reference city; any city
is just a JSON profile.

Out of the box it runs a self-contained demo with made-up events and practice
money. The same code can serve a real city: see "Running a real city".

## Stack

- **Backend**: Python / FastAPI, SQLite. No build step.
- **Frontend**: vanilla JS (ES2022), MapLibre GL + OpenStreetMap raster tiles.
  MapLibre comes from a CDN, pinned by hash.
- **Protocol**: Nostr NIP-52 calendar events + the Città Nostr accessibility
  tag convention — see `docs/EVENT_SCHEMA.md`.
- **Money and signatures**: the standard libraries `cashu-ts` and `nostr-tools`,
  included in `static/vendor/`. The project has no cryptography of its own.

The browser talks to relays **directly** over WebSocket; the server only has
to serve static files and city profiles. The indexer is optional and powers
server-side search/geo queries later.

## Run it

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

uvicorn server.app:app --reload --port 8400
# open http://localhost:8400
```

Buy a ticket with practice money, use it at the door, try to use it twice, then
cash out as the organiser would. Nothing is published, no payment is real, and
reloading the page starts again. Only the map needs the internet.

`/?city=bari` opens the live view instead. It reads public Nostr relays and uses
the Cashu project's [public test mint](https://testnut.cashu.space), whose money
is also fake. It shows no events until someone publishes some. To publish the
demo dataset to the relays yourself:

```bash
python -m tools.seed_events --city bari --dry-run            # inspect first
python -m tools.seed_events --city bari --update-allowlist   # publish + trust
```

This is public: relays may keep the events forever. `--update-allowlist` writes
the generated keys into `trustedPublishers` / `trustedPlaces` in the city
profile, so the client shows them with a ✓. Keys persist in
`data/demo_keys.json`, which Git ignores, so running it again *replaces* the
published data. The demo content, including every coordinate, lives in
`config/cities/bari.demo.json`.

Optional — run the indexer (foundation for server-side search):

```bash
python -m server.indexer --city bari --once   # sync to SQLite and exit
curl 'localhost:8400/api/events?city=bari&a11y=wheelchair'
```

## Browsing events

Select an event in the list or on the map to open its details. Enter and
Space open the selected event and Escape closes it. On small screens, expand
the accessibility and category filters above the results. The list, time
slider and ticket controls work even when MapLibre cannot start or an event
has no coordinates.

## Checks

With the demo server running on port 8400, two scripts drive the app in Chrome.
`test_events.js` browses, buys and uses a ticket. `test_wallet.js` breaks the
connection to the mint at the worst moments and checks that no money is lost or
invented. They block external requests and need Node.js, Chrome and
`playwright-core` 1.51.1 (test only). To keep the browser driver outside the
project, run this from the project root in a second terminal.

```bash
(
  driver=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$driver"' EXIT
  npm install --prefix "$driver" --ignore-scripts playwright-core@1.51.1 &&
    export NODE_PATH="$driver/node_modules" &&
    node tools/test_events.js && node tools/test_wallet.js
)
```

## Layout

```
config/cities/bari.json   city profile: relays, mints, bounds, languages, branding
server/app.py             FastAPI: static files, the demo, /api/cities, /api/events
server/indexer.py         relay -> SQLite indexer (optional service)
server/nostr_util.py      event id, geohash, NIP-52 parsing (stdlib only)
static/                   the web client (index.html, css/, js/, vendor/)
static/js/wallet.js       tickets and balance, on top of cashu-ts
static/js/demo_mint.js    the demo's practice mint, which runs in the page
tools/seed_events.py      sign + publish demo events
docs/EVENT_SCHEMA.md      the publishing convention organizations follow
```

## Running a real city

1. Copy `config/cities/bari.json` to `<id>.json` and change the id, names, map
   centre, bounds, relays, languages and `timezone`.
2. **Empty `trustedPublishers` and `trustedPlaces`.** Bari's lists hold demo keys
   whose secrets were published in this repository, so anyone can sign as them. Add the
   public key of each organisation once you have confirmed it with them. While
   the lists are empty, anyone can publish to the page.
3. Set `mints` to a mint you run or trust (next section).
4. Start it over HTTPS, with your city in place of the demo:

   ```bash
   CITTANOSTR_CITY=<id> uvicorn server.app:app --port 8400
   ```

Without HTTPS the events still show, but the wallet stays off.

### The mint

Tickets need a Cashu mint connected to a Lightning node. Two established ones
are [CDK mintd](https://github.com/cashubtc/cdk) and
[Nutshell](https://github.com/cashubtc/nutshell). The mint must support NUT-07,
NUT-08 and NUT-09, which the wallet uses to give change and to recover from lost
connections.

**Whoever runs the mint holds the buyers' money** from the purchase until the
organiser cashes out, and can lose it or refuse to pay. Depending on the country
this may be a regulated activity, so take legal advice before using real money.
Start with small amounts. This project has been tested with test money only.

## Trust model

Every event is verified twice over before display:

1. **Integrity** — the event id must equal the SHA-256 of the canonical
   NIP-01 serialization, and the BIP-340 Schnorr signature must verify
   against the author pubkey. The browser does this with `nostr-tools`; the
   indexer does the same via coincurve. Invalid events are dropped and counted
   (`pool.rejected`, console warning).
2. **Authorization** — if `trustedPublishers` / `trustedMerchants` in the
   city profile are non-empty, only events/merchants signed by those pubkeys
   are accepted (client and indexer both enforce events; the client enforces
   merchants). Empty lists = open bootstrap mode. The seeder's
   `--update-allowlist` flag maintains the lists for the demo identities.

3. **Identity** — publishers' kind-0 profiles are fetched (for allow-listed
   keys immediately, otherwise on discovery) and shown as
   "pubblicato da \<name\> ✓" where ✓ marks an allow-listed key. Profiles
   carry a `cittanostr` extension with the org's home venue and geohash —
   see `docs/EVENT_SCHEMA.md`.

## Troubleshooting: stale relay data

Relays never forget. If you published with an older seeder version you will
see the *old* events (different keys, different d-tags) alongside or instead
of the new data — symptoms: outdated titles, "Luoghi 0", no publisher names.
Fix: re-run `python -m tools.seed_events --city bari --update-allowlist`.
Populating the allow-lists automatically hides everything signed by the old
throwaway keys, and the new deterministic d-tags keep future re-runs
idempotent. Also hard-reload the browser (the HTML now carries `?v=`
cache-busters on all assets, so this is only needed once).

## Tickets and money

**Lightning pays, Cashu is the ticket.** Events may carry
`["price", "<amount>", "sat"]`.

1. The buyer selects "Buy ticket" and pays a Lightning invoice from any
   Lightning wallet. They need no account or balance here.
2. The city's mint then issues Cashu tokens worth the price. Those tokens are
   the ticket, shown as a QR code.
3. At the door the organiser redeems the ticket, by pasting its code into this
   app's wallet or with any Cashu wallet that accepts the city's mint. The mint
   honours each token once, so a copy is refused.
4. The organiser cashes out to their own Lightning wallet.

A buyer who cannot attend can redeem the ticket into their own balance and cash
out in the same way. The mint may charge small fees, so the organiser can receive
slightly less than the price.

Every operation is saved in the browser before the mint hears of it. If a reply
is lost or the page is closed, the wallet asks the mint what happened the next
time it opens, and never repeats a payment.

## Known limitations

- A ticket is like cash: whoever copies it first can use it. Locking tickets to
  the organiser (NUT-11) would fix this.
- Tickets and balance live only in the browser. Clearing its data deletes them.
- A ticket proves payment of its value, not a seat: there is no limit on the
  number sold, and it does not check the event's name.
- The app shows ticket QR codes but cannot scan them; a Cashu wallet app can.
- No marker clustering (fine up to a few hundred nodes).
- Place kind 33888 is a provisional convention (documented).
- The indexer stores events only; places/profiles indexing comes with
  server-side search.

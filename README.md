# città nostr — v0.8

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

The browser talks to relays **directly** over WebSocket. The server serves
the app, city profiles and demo data. The indexer is optional and powers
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

## Use it with other people

Choose **Live** or open `/?city=bari`. Visitors need no account. This view
uses public relays, so the listings depend on what people actually publish.
The sample Bari feed is open to any signer. Its public test mint uses fake
funds. Anyone can claim a name in an open feed.

1. Open the same live city on two devices. The profiles must share a
   `communityTag` and at least one reachable relay that accepts the post.
2. On the organiser's device, enable a [NIP-07 browser signer](https://github.com/nostr-protocol/nips/blob/master/07.md).
   Choose **Publish on Nostr** and **Connect signer**. The app asks the signer
   for a public key and signatures. Never paste a private key into the page.
3. Enter an event or place. Times are entered in the device time zone shown
   on the form and displayed in the city's time zone. Pan the map beforehand
   and choose **Use map centre**, or enter coordinates. Places require a point.
4. **Sign and publish** sends the listing to the displayed relays. It can
   remain public indefinitely. The form reports acceptance by each relay.
   If a reply goes missing, retry without editing to resend the identical post.
5. The second device should receive the listing without refreshing. Check the
   time slider, category and accessibility filters. For a place, check the map
   layers. Reconnect the signer to edit one of its listings in the current feed.
   An edit keeps the original address and replaces the previous version.

The bundled examples stay local. The separate `tools.seed_events` utility
publishes publicly unless invoked with `--dry-run`. Its `--update-allowlist`
option adds demo keys to the profile and can exclude real contributors.

## Lightning testnet

The default demo simulates payment entirely in the browser. To keep the
example listings but request actual Bitcoin testnet invoices, supply the
public HTTPS URL of a Cashu mint backed by a testnet Lightning node.

```bash
CITTANOSTR_TESTNET_MINT=https://mint.example uvicorn server.app:app --port 8400
```

Replace the example URL. Open `/` and check for **Testnet**. Pay with a funded
testnet Lightning wallet. The mint must allow browser requests from the site.
This mode retains tickets in a separate testnet store across reloads. It never
falls back to the practice mint. A public fake-money mint is insufficient for
this test. The app checks the invoice network prefix, but only the operator
can establish how the mint is backed. For a shared testnet city, configure
its profile as described below.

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

With the default demo running on port 8400, these checks drive Chrome.
They test a ticket from purchase through redemption, interrupt mint requests,
and publish and edit signed listings between independent browser sessions over
a loopback WebSocket relay. They use local test identities and no external
services. Run from the project root in a second terminal with Node and Chrome.

```bash
(
  driver=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$driver"' EXIT
  npm install --prefix "$driver" --ignore-scripts playwright-core@1.51.1 ws@8 &&
    export NODE_PATH="$driver/node_modules" &&
    node tools/test_events.js && node tools/test_wallet.js && node tools/test_nostr.js
)
```

## Layout

```
config/cities/bari.json   city profile: relays, mints, bounds, languages, branding
server/app.py             FastAPI: static files, the demo, /api/cities, /api/events
server/indexer.py         relay -> SQLite indexer (optional service)
server/nostr_util.py      event id, geohash, NIP-52 parsing (stdlib only)
static/                   the web client (index.html, css/, js/, vendor/)
static/js/publish.js      event and place editor using a browser signer
static/js/wallet.js       tickets and balance, on top of cashu-ts
static/js/demo_mint.js    the demo's practice mint, which runs in the page
tools/seed_events.py      sign + publish demo events
docs/EVENT_SCHEMA.md      the publishing convention organizations follow
```

## Running a real city

1. Copy `config/cities/bari.json` to `<id>.json` and change the id, names, map
   centre, bounds, relays, languages and `timezone`.
   Give the city its own `communityTag` and use relays that allow local
   organisations to write without an additional authentication challenge.
2. Enter verified hex public keys in `trustedPublishers` for events and
   `trustedPlaces` for places. **An empty list is open to everyone.** These
   lists control the city's view. The relay has its own write policy.
   Previous releases exposed the Bari demo keys. Never trust them.
3. Set `mints` to an HTTPS mint you operate or trust. Set `lightningNetwork`
   to `testnet` for a pilot and `mainnet` for Bitcoin. The sample profile's
   `practice` setting and mint are only for fake money. All participants must
   agree on a mint. A user of another mint cannot redeem the ticket here.
   Testnet and mainnet have separate browser stores. Switching networks does
   not migrate existing balances. Keep the original profile available until
   outstanding tickets and balances have been settled.
4. Put the server behind HTTPS and start it with your city as the default.
   Replace `mycity` with the profile filename without the extension.

   ```bash
   CITTANOSTR_CITY=mycity uvicorn server.app:app --port 8400
   ```

Outside localhost, HTTPS is required for publishing and the wallet.

### The mint

Tickets need a Cashu mint connected to a Lightning node. Two established ones
are [CDK mintd](https://github.com/cashubtc/cdk) and
[Nutshell](https://github.com/cashubtc/nutshell). The mint must support NUT-07,
NUT-08 and NUT-09, which the wallet uses to give change and to recover from lost
connections.

**Whoever runs the mint holds the buyers' money** from the purchase until the
organiser cashes out, and can lose it or refuse to pay. Depending on the country
this may be a regulated activity, so take legal advice before using real money.
Before accepting money, check issuance, recovery, redemption and withdrawals
with the intended operator. The bundled checks use simulated payments.

## Trust model

Every event is verified twice over before display:

1. **Integrity** — the event id must equal the SHA-256 of the canonical
   NIP-01 serialization, and the BIP-340 Schnorr signature must verify
   against the author pubkey. The browser does this with `nostr-tools`; the
   indexer does the same via coincurve. Invalid events are dropped and counted
   (`pool.rejected`, console warning).
2. **Authorization** — if `trustedPublishers` / `trustedPlaces` in the
   city profile are non-empty, only events/merchants signed by those pubkeys
   are accepted (client and indexer both enforce events; the client enforces
   merchants). Empty lists = open bootstrap mode. The seeder's
   `--update-allowlist` flag maintains the lists for the demo identities.

3. **Identity** — publishers' kind-0 profiles are fetched (for allow-listed
   keys immediately, otherwise on discovery) and shown as
   "pubblicato da \<name\> ✓" where ✓ marks an allow-listed key. Profiles
   carry a `cittanostr` extension with the org's home venue and geohash —
   see `docs/EVENT_SCHEMA.md`.

## Troubleshooting missing listings

The relay counter measures connected sockets. A relay can still refuse a
subscription or a write. Check the publication result, the city tag and the
publisher's public key. If the relay refuses a write, use a relay that accepts
the organiser's account. There is no need to seed the public relays.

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

The live wallet saves pending transfers before submitting them. If a reply
is lost, reopen the wallet to check the mint's records before paying again.

## Known limitations

- The editor supports timed events and places. It has no deletion or
  moderation controls. Relays requiring NIP-42 authentication need separate
  support. Each subscription requests up to 500 records per kind group.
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

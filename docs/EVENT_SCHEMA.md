# Città Nostr — Event Schema (v0.1)

Events are standard **Nostr NIP-52 calendar events**, so any Nostr client can read
them. Città Nostr adds two conventions on top: a community tag and an
accessibility vocabulary.

## Kinds

| kind  | meaning                          |
|-------|----------------------------------|
| 31923 | time-based event (has start/end unix timestamps) |
| 31922 | date-based event (all-day / multi-day, ISO dates) |

Both are addressable. The latest event with the same `(kind, pubkey, d)`
wins. In a timestamp tie, keep the lexicographically lowest event id.
The live editor signs timed events with the author's NIP-07 signer. Other
clients can also publish by following [NIP-52](https://github.com/nostr-protocol/nips/blob/master/52.md)
and including the city's community tag.

## Tags

```
["d",        "<stable-uuid>"]                  required — replaceability key
["title",    "Notte della Taranta a Bari"]     required
["start",    "1760713200"]                     required (31923: unix seconds)
["D",        "20378"]                          UTC day number (start divided by 86400, rounded down)
["start_tzid", "Europe/Rome"]                  optional IANA time zone
["price",    "210", "sat"]                     optional ticket price in whole sat
["end",      "1760727600"]                     optional
["location", "Teatro Petruzzelli, Bari"]       human-readable place
["g",        "sr1n0..."]                       geohash (precision ≥ 7 recommended)
["t",        "bari"]                           required — community tag from city profile
["t",        "musica"]                         zero or more category tags
["a11y",     "wheelchair"]                     zero or more accessibility tags
["l",        "it", "ISO-639-1"]                content language (optional)
["image",    "https://..."]                    optional poster
```

`content` = plain-text description.

## Accessibility vocabulary (`a11y` tag values)

Controlled vocabulary, one tag per feature. **Absence means "unknown", not "no".**

| value               | meaning                                  |
|---------------------|------------------------------------------|
| `wheelchair`        | wheelchair accessible venue              |
| `step-free`         | step-free route from street to seat      |
| `accessible-toilet` | accessible toilet available              |
| `hearing-loop`      | induction loop / assistive listening     |
| `sign-language`     | LIS / sign language interpretation       |
| `audio-description` | audio description available              |
| `quiet-space`       | quiet room or sensory-friendly session   |
| `family-friendly`   | suitable for children / strollers        |

The vocabulary can grow, but values are append-only — never reuse a value with
a different meaning, since old events stay on relays forever.

## Why a `t` community tag and not relay scoping alone?

Dedicated city relays are the goal (local control), but during bootstrap events
also travel over public relays (global redundancy). The `["t", "bari"]` tag lets
clients subscribe meaningfully on *any* relay; the city relay list in the city
profile is the trust/priority layer on top.

## Organization & merchant profiles (kind 0)

Every publisher (organization or merchant) SHOULD publish a standard kind-0
profile. The client resolves author pubkeys to display names through these
("pubblicato da Fondazione Teatro Petruzzelli ✓"). città nostr adds an
optional extension object inside the kind-0 JSON content:

```json
{
  "name": "Teatri di Bari — Kismet",
  "about": "...",
  "cittanostr": {
    "city": "bari",
    "role": "organization",        // or "merchant"
    "venue": "Teatro Kismet OperA",
    "address": "Strada San Giorgio Martire 22/F, Bari",
    "g": "sr1mu..."                // home-venue geohash
  }
}
```

Events still carry their own `g`/`location` (an org can host an event
anywhere); the profile geohash is the organization's *home* venue. Keeping
venue coordinates in profiles means a wrong location is fixed in one place
by the org itself — not by every client.

## Places (kind 33888, provisional)

Parameterized-replaceable "place node": anything with a fixed location that
participates in the network — shops, restaurants, venues, stations, churches,
info points. Same replaceability rules as events. The kind number is a città
nostr convention until a suitable NIP standardizes place directories.

```
["d",        "<stable-id>"]            required
["title",    "Caffè del Borgo"]        required — display name
["type",     "food"]                   place type (see vocabulary below);
                                       missing -> "merchant",
                                       unknown -> rendered as "poi"
["location", "Piazza Mercantile, Bari"]
["g",        "sr1n0..."]               geohash
["t",        "bari"]                   required — community tag
["t",        "caffè"]                  zero or more category tags
["ecash",    "https://mint.example"]   one per accepted mint;
                                       presence = "accepts ecash";
                                       absence = does not (yet) accept
```

### Place type vocabulary

| type        | rendered as            |
|-------------|------------------------|
| `venue`     | cultural venue / box office |
| `merchant`  | shop                   |
| `food`      | food & drink           |
| `transport` | station, terminal, mobility |
| `worship`   | place of worship       |
| `poi`       | point of interest      |
| `info`      | tourist info point     |

Append-only, like the a11y vocabulary. Each type is a toggleable map layer
in the client.

The `ecash` tags are orthogonal to type — a castle box office can accept
ecash, a church likely won't. Unlike `a11y` (where absence means *unknown*),
absence of any `ecash` tag is shown as "ecash not available": the place stays
in the directory, just without the amber highlight. The map thereby shows
ecash adoption spreading through the city. The `trustedPlaces` allow-list in
the city profile gates display exactly like `trustedPublishers` gates events.

`content` = short description. The client renders merchants as amber squares
(events are circles) and shows the mint URLs in the popup. The
`trustedMerchants` allow-list in the city profile gates display exactly like
`trustedPublishers` gates events.

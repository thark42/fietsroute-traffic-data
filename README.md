# Road closures and events for cyclists, Haaglanden (NL)

A small file with the roadworks, closures and events that matter to cyclists
in and around The Hague for the next 14 days, made every two hours from the
national open data feed of [NDW](https://opendata.ndw.nu/). The national feed
is about 175 MB of XML, too much for a phone.

**Data:** [`closures.json`](../../raw/data/closures.json) on the `data` branch
(only the latest version is kept).

## What is in it

`notices[]`, each with:

| Field | Meaning |
|---|---|
| `kind` | `works`, `event` (with `eventType`, e.g. `bicycleRace`, `market`), or `bridge`: planned openings of a movable bridge (`at`, a period in `times` per opening, `place` from OpenStreetMap when known; from NDW's bridge openings feed) |
| `place`, `by` | street and town, road authority |
| `what`, `effect` | the feed's fixed phrases, in English |
| `notes` | free text, in Dutch except for common phrases |
| `times` | `[start, end]` in unix seconds; `end` null = open |
| `closures[]` | `line` (`[lon, lat]`, in the closed direction), `times`, and `bike` |
| `detours[]` | signposted detours for cyclists |
| `at` | `[lon, lat]` of an event, or of works with `restriction` |
| `restriction` | `true`: works the road authority marked as a restriction for cyclists and pedestrians without closing a stretch for them (`closures` is empty; only the point is known) |

`bike` is `closed` when the road authority marked the closure as applying to
bicycles, and `maybe` when the feed does not say whom it applies to (it does
not tell "cars only" from "everyone").

Closures for other vehicles only and motorway works are left out, and so are
phone numbers, e-mail addresses and notes that name a contact person.

No guarantees: the source can be incomplete or late. Follow the signs on the
road.

## OpenStreetMap files (branch `osm`, weekly)

`cycle-barriers.json`: bike barriers with their kind (`[lon, lat, code]`: `s`
single, `d` double, also diagonal and tilted, `t` triple, `u` unknown).
`bridges.json`: movable bridges on roads and paths (`line`, `movable`, `name`).
OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/).

## Licence

Data: NDW open data, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
([terms](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden/)). Code: MIT.

## Run it

    node test.mjs
    node build.mjs closures.json

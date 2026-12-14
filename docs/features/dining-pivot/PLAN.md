# Plan: Dining Pivot

Status: Ready (2026-12-14). Inputs: [BRAINSTORM.md](./BRAINSTORM.md), [restaurant-menu-data/RESEARCH.md](../restaurant-menu-data/RESEARCH.md).

## Changes from the brainstorm

- **Restaurant source is Overture Maps Places, not the Foursquare OS download.** Overture is public on S3 (`s3://overturemaps-us-west-2/release/<release>/theme=places/`), no key, monthly releases, CDLA-Permissive-2.0 / Apache, and already merges Foursquare + Meta + Microsoft data. Measured 2026-12-14 on release `2026-11-18.0`: 7,028 `food_and_drink` places in the Charlotte bbox, 83% with a website, 384 flagged `permanently_closed`.
- **Map is MapLibre GL JS + OpenFreeMap tiles** (`https://tiles.openfreemap.org/styles/liberty`), not MapKit JS. No key, no Apple terms gate. Attribution: OpenFreeMap, OpenMapTiles, OpenStreetMap contributors, Overture.
- Public Overpass is ruled out: it returns 502 "at capacity" and states it is not for automated use.

## Decisions carried in

- Ratings: integer 1–10, rendered as half-stars out of 5. No sentiment tags.
- Restaurant axes, all scored and all averaged into the visit's overall: `food`, `service`, `speed`, `crowd`, `vibe`, `value`. Each nullable; overall = mean of non-null axes.
- Every score counts toward friends and global aggregates regardless of privacy. `privacy` (`public` | `friends` | `private`) controls who sees the visit itself: name, notes, dish notes.
- Friends and global scores are only returned when ≥ 3 distinct users rated (`MIN_RATERS = 3`), so a private rating can't be read back out of a 1-person average.
- Each user counts once: aggregate = mean of per-user means. Ranking uses a Bayesian mean: `(C*m + n*mean)/(C + n)` with `C = 5`, `m = 6.5`.
- Dishes are always public. Exact-name dedupe per restaurant via a deterministic id.
- Recipes hidden from frontend nav; backend untouched.
- Groups and menu import are post-live slices.

## Restaurant loading (lazy, newest data)

1. **Tile build** — `scripts/build-tiles.py` (Python + duckdb), run by `.github/workflows/build-tiles.yml` monthly (cron, 3rd of month) and on dispatch. Reads the newest Overture release, filters `list_contains(taxonomy.hierarchy, 'food_and_drink')` and `operating_status != 'permanently_closed'` within the contiguous-US bbox, groups by geohash-5, writes `tiles/<release>/<gh5>.json` and then `tiles/latest.json` = `{ "release": "<release>" }` to the tiles bucket.
2. **Lazy load** — on `/restaurants/nearby`, compute the 9 geohash-5 cells around the point. For each, read `cells` row; if missing or `release !== latest`, fetch the tile from S3 and BatchWrite into `restaurants`, then put the `cells` row. Missing tile (no places) still writes a `cells` row with `count: 0`.

Tile row shape: `{ id, name, category, address, city, region, postcode, website, phone, lat, lng }`.

## DynamoDB tables (deployed with `xomappetit-` prefix, PAY_PER_REQUEST)

| Table | Keys | GSIs | Notes |
|---|---|---|---|
| `restaurants` | PK `restaurantId` | `gh5-index` (PK `gh5`) | `restaurantId` = `ov_<overtureId>` or `u_<uuid>`. Attrs: name, nameKey, category, address, city, region, postcode, website, phone, lat, lng, gh5, source (`overture`\|`user`), release, createdByUserId?, createdAt, updatedAt |
| `cells` | PK `gh5` | — | release, count, loadedAt |
| `dishes` | PK `dishId` | `restaurant-index` (PK `restaurantId`, SK `nameKey`) | `dishId` = `d_` + sha1(restaurantId + '|' + nameKey) first 20 hex. Attrs: name, nameKey, description?, price?, createdByUserId, createdAt |
| `visits` | PK `visitId` | `user-index` (PK `userId`, SK `visitedAt`), `restaurant-index` (PK `restaurantId`, SK `visitedAt`) | ratings `{food,service,speed,crowd,vibe,value}`, overall, notes, privacy, dishRatings `[{dishId, score, notes}]`, createdAt, updatedAt |
| `user-scores` | PK `userId`, SK `targetKey` (`R#<restaurantId>` \| `D#<dishId>`) | `target-index` (PK `targetKey`, SK `userId`) | Per-user rollup from that user's visits: mean, count, lastAt, axes means (restaurants only), restaurantId |
| `scores` | PK `targetKey` | — | Global rollup over `user-scores` via `target-index`: raters, mean, bayes, axes means |

`nameKey` = lowercase, NFKD-stripped accents, non-alphanumerics → single space, trimmed.

Recompute on every visit write/edit/delete: for that user, recompute `user-scores` for the restaurant and each touched dish from the user's visits to that restaurant (`user-index` filtered, or `restaurant-index` filtered by userId); then recompute `scores` for each touched target from `target-index`.

## API (all POST, JSON body, Cognito JWT; caller = `sub`)

Score shape returned everywhere: `{ mean: number|null, raters: number, bayes?: number }` with `mean: null` when `raters < 3` (except `me`).

| Route | Body | Returns |
|---|---|---|
| `/restaurants/nearby` | `{ lat, lng, q? }` | `{ restaurants: [{ ...restaurant, distanceM, me: Score\|null, everyone: Score }] }` sorted by distance (≤ 200), `q` = contains match on nameKey |
| `/restaurants/get` | `{ restaurantId }` | `{ restaurant, scores: { me, friends, everyone, axes: { me, everyone } }, dishes: [{ ...dish, me, friends, everyone, myNotes: [] }], myVisits: [], visibleVisits: [] }` |
| `/restaurants/add` | `{ name, lat, lng, address?, category? }` | `{ restaurant }` (source `user`) |
| `/restaurants/mine` | `{}` | `{ restaurants: [{ restaurant, me, visitCount, lastAt }] }` sorted by my mean desc |
| `/dishes/add` | `{ restaurantId, names: string[] }` or `{ restaurantId, name, description?, price? }` | `{ dishes }` (existing returned on dedupe) |
| `/visits/log` | `{ restaurantId, visitedAt?, ratings, notes?, privacy, dishRatings: [{ dishId? , name?, score, notes? }] }` | `{ visit }` (dishes created by name if no id) |
| `/visits/edit` | `{ visitId, ...same fields }` | `{ visit }` |
| `/visits/delete` | `{ visitId }` | `{ ok: true }` |
| `/visits/list` | `{ userId? }` | caller's own, or another user's filtered by privacy + friendship |
| `/discover/nearby` | `{ lat, lng, scope: 'friends'\|'everyone' }` | `{ restaurants: [{ restaurant, score, distanceM }] }` ranked by bayes, `everyone` requires raters ≥ 3; plus `{ recentVisits }` visible to the caller |

Friendship and visibility reuse `shared/friendships.js` and `shared/blocks.js`.

## Implementation slices (PRs)

| # | Repo | PR | Depends on |
|---|---|---|---|
| 1 | infrastructure | Tables, tiles bucket, new Lambda definitions + routes, IAM (Lambda read tiles bucket; backend deploy role write tiles bucket) | — |
| 2 | backend | Directory: `shared/geohash.js`, `shared/names.js`, `shared/tiles.js`, `restaurants-nearby/get/add`, tile build script + workflow, tests | 1 deployed |
| 3 | backend | Visits + dishes + scores: `dishes-add`, `visits-log/edit/delete/list`, `restaurants-mine`, `shared/scores.js`, tests; `restaurants-get` filled with scores/dishes/visits | 2 |
| 4 | backend | `discover-nearby` | 3 |
| 5 | frontend | Hide recipes; Places home (nearby + search + mine), place page, log-visit flow with half-star inputs | 2–3 contract |
| 6 | frontend | Map (MapLibre + OpenFreeMap) + Discover page | 4 contract |

Post-live: groups as a friend-list lens, menu import (photo/URL → Haiku 5.5 → `dishes/add`), community hardening.

## Verification before calling it live

- Infra apply green in Actions; backend deploy green; frontend deploy green.
- Live: `/restaurants/nearby` at Charlotte (35.2271, -80.8431) returns Overture places; log a visit with dish ratings; `/restaurants/get` shows my scores; site loads and logs a visit end to end.

# Brainstorm: Dining Pivot

**Date**: 2026-12-14
**Status**: Ready for `/plan` (epic)
**Inputs**: `docs/features/restaurant-menu-data/RESEARCH.md`, `README.md`, `SCHEMA.md`, `shared/cook-aggregates.js`, frontend `src/app` + `src/components`.
**Fixed decisions (not re-litigated here)**: recipes are hidden in the frontend while the backend Lambdas and tables stay. Stack is Lambda Node 20 CommonJS, DynamoDB, the shared xomware-users Cognito pool, and static Next.js on S3/CloudFront. No Supabase.

Both `docs/architecture.md` files (backend and frontend) are still the unfilled template, so everything below is anchored on README, SCHEMA and code.

---

## Premise check

The core job is "I'm at the sushi spot and can't remember which rolls I liked." That is a **personal dish memory** problem first. Maps, discovery, groups and community menus are secondary. Every slicing choice below protects one thing: the first shippable slice must answer that question by itself, with zero community data and zero map.

Assumptions worth confirming:

- **"Love/like/meh/hate" plus a 1–10 score is redundant as two inputs.** If both are captured, they will disagree ("meh" at 8). Proposal: sentiment is the fast first tap and pre-fills the score (love=9, like=7, meh=5, hate=2). A slider refines it. Only `score` is stored, and sentiment is derived from score bands. The "why" stays as free-text notes, plus optional quick chips (too salty, small portion, would reorder).
- **"Crowded" and "speed" are not quality axes.** Packed isn't bad and quiet isn't good, so averaging them into an overall score is meaningless. Proposal: food, service, vibe and value are quality axes (1–10). Crowdedness and speed are descriptive scales (quiet↔packed, slow↔fast) that are shown but never folded into a score. Overall is its own explicit input, not a computed mean.
- **Heavy regulars skew the aggregate.** The recipe recompute counts every event (`cook-aggregates.js`: "We do not dedupe per user"). For restaurants, a regular with 30 visits would swamp everyone else. Dining needs per-user-first aggregation (see below).
- **Menu items are facts, ratings are opinions.** Privacy applies to visits and ratings, never to the dish row itself. A private user adding "Spicy Tuna Roll" to a restaurant still creates a public item, with their name withheld. This needs Dom's sign-off, because the alternative (private items) breaks dedupe.
- **Which metro is first?** The FSQ seed has to start somewhere. This is unknown and Dom needs to name it.

---

## Phase 1: Explore

**Restaurant data and search**
- Seed FSQ OS Places for the user metros into DynamoDB with a geohash GSI (research rec)
- Compile FSQ into static per-geohash JSON tiles on CloudFront and search client-side. DynamoDB rows exist only for restaurants with activity
- No seed: MapKit JS search on the client, with a row created lazily on first visit (Apple Place ID + name/coords). Blocked on Apple storage terms
- Hybrid: seed known metros, and fall back to MapKit search for unseeded areas
- Overture places as the seed instead of FSQ (broader, CDLA + Apache)
- User-added restaurants only, with no seed (cold start kills it)
- Foursquare paid API for search, caching only the ID (terms forbid caching names, so it fails the same way Google does)

**Data model**
- New dining tables mirroring the recipe/cook pattern: `restaurants`, `dishes`, `visits`, `visit-participants`, plus rating rows
- A single-table design for the whole dining domain (`PK=REST#id`, `SK=ITEM#…/VISIT#…`)
- Reuse the `recipes` table with `kind=dish` and `cooks` as visits. This is rejected: recipes are being kept as-is, and the axis sets, scale (1–5 vs 1–10) and privacy semantics all differ
- Per-user summary rows (`userId + dishId → sum, count, last`) maintained on write, so "my score" is one read
- Aggregates recomputed from scratch per restaurant on each write (the current recipe pattern), vs incremental counters via `ADD`
- Store aggregates in a separate stats row so the restaurant directory row stays immutable/seed-owned

**Rating UX at the table**
- "Quick log": GPS → nearest 5 restaurants → tap one → dish list with my prior scores inline → tap sentiment per dish → done. Notes and axes are optional and editable later
- Show the "your past rating" chip on each dish before ordering. This is the core value and is read-only, no logging needed
- Pre-visit "planning" mode: friends' top dishes at this place
- Offline-tolerant queue (localStorage) for basements with no signal
- Photo-first logging (snap the dish, attach it to the item)
- Beli-style pairwise comparison ("better or worse than X?") instead of absolute scores. Interesting, but Dom chose 1–10

**Aggregate display**
- Three columns everywhere: Me / Friends / Everyone, each with a count
- A Bayesian average for "Everyone" so one 10/10 doesn't top the map
- Group lens: "Sushi crew: 8.4 (5 of 6 rated)"
- Only `public` ratings feed global. `friends` ratings feed the friends view. `private` ratings show only to self

**Groups**
- Groups as a saved filter over existing friends (members must be friends). No new privacy level
- Groups as a 4th privacy level (`group`): more power, much more gating logic everywhere
- Groups that can include non-friends (invite links)
- Visits tagged with a group, and a group "wishlist" of places to try

**Community items, dedupe and moderation**
- Restaurant-scoped fuzzy match with a `nameKey` plus aliases, and `confirmations` = distinct raters (research §5)
- Rating an item counts as a confirmation. N=1 items are shown with an "added by a user" tag
- Menu import (photo/URL/PDF) through Haiku 5.5, reusing the recipe import flow, with the user confirming a draft list
- Extend `reports-add` with `refType: restaurant | dish`, plus an admin merge tool (merge loser → alias, repoint ratings)
- Duplicate restaurants: the same fuzzy match on name within the geohash neighbourhood

**Map and discovery**
- MapKit JS with clustered annotations. Filters: cuisine, my score, friends' score, "not visited", group, "friends hated"
- Discovery list ranked by a friends-weighted Bayesian score, with a "trusted friends" boost later
- "Hated by friends" as a first-class filter (Dom asked for hate as well as like)
- Discovery feed = the existing friends feed extended with visit activity

---

## Phase 2: Converge

The real fork is **how restaurant data gets seeded and searched**. Most other questions (data model, aggregates, groups, dedupe) have one clearly better answer that holds under every option, so they are listed once under "Shared across all options".

### Option 1: Own the directory (FSQ seed → DynamoDB)

**What**: Import FSQ OS Places restaurants for chosen metros into a `restaurants` table with a geohash GSI. All search and map data is served from our API.

**How it works**: A one-off script (like `scripts/seed-starter-library.js`) pulls a metro from the FSQ Iceberg catalog / Hugging Face mirror via DuckDB, filters to food categories, and batch-writes rows keyed by `fsq_place_id`. Rows carry name, lat/lng, address, website, category, `geohash5` and `geohash7`.
- `/restaurants/nearby` queries the current geohash5 cell plus its 8 neighbours, then sorts by distance in Lambda.
- `/restaurants/search` loads those cells and filters names in memory.
- Users can add missing places, with fuzzy dedupe on name + geohash.

**Pros**:
- Matches the research recommendation. Apache 2.0 means no storage-term risk
- Searching from our own data makes the map, feed and aggregates all one join on `restaurantId`
- Fits the codebase's existing script-plus-table pattern
- Write cost is trivial: ~30k rows per metro is cents

**Cons / Risks**:
- DynamoDB has no text search. Cross-metro name search ("that place in Brooklyn" while you're in Manhattan) needs a city-scoped scan or a wider cell sweep
- Refresh cadence and coverage of FSQ OS are unknown (research open question)
- New metros need a re-run, so a user travelling to an unseeded city finds nothing except user-add

**Best if**: users cluster in a few metros, and a GPS "nearby" is the main entry point at the table.

### Option 2: Static directory tiles + lazy rows

**What**: Compile FSQ into gzipped per-geohash4 JSON tiles on S3/CloudFront. The client searches and maps from tiles, and a DynamoDB `restaurants` row is created only when someone first visits or rates a place.

**How it works**: The same DuckDB pull writes `tiles/<geohash4>.json.gz` (each a list of `[fsqId, name, lat, lng, category]`) instead of DynamoDB rows. The frontend fetches 1–4 tiles around the user, caches them, and does instant fuzzy autocomplete locally. On first log, `/restaurants/ensure` upserts the row from the tile record by `fsq_place_id`. User-added places live in DynamoDB and are merged into results through a small `/restaurants/nearby-custom` call.

**Pros**:
- Instant search and autocomplete with zero Lambda/DynamoDB cost, and it works on flaky table-side signal after the first load
- DynamoDB only holds restaurants that matter, which keeps aggregates and stats rows small
- Adding a metro means uploading files. No table writes

**Cons / Risks**:
- Two sources of truth (tiles + table) that must merge correctly. User-added places need the extra call
- More moving parts: tile build pipeline, cache invalidation, client-side search code
- Tile size is unmeasured. Dense geohash4 cells (Manhattan) could run to several hundred KB gzipped, which is a lot on cellular

**Best if**: Option 1's search latency or cross-cell name search turns out bad in practice. It is a good upgrade path, not a starting point.

### Option 3: No seed, lazy on-demand via Apple MapKit search

**What**: Skip the dataset. The client uses MapKit JS place search, and the first visit stores Apple Place ID + name + coordinates as our `restaurants` row.

**How it works**: The log flow calls `mapkit.Search` / `PointsOfInterestSearch` near the user. Picking a result calls `/restaurants/ensure` with the Apple Place ID, and the backend creates the row. There is no import, no pipeline and no metro limit.

**Pros**:
- Fastest MVP: works everywhere on day one, with no data pipeline
- Apple Place IDs are explicitly storable, and the native place card comes free

**Cons / Risks**:
- **Blocked on the unread Apple terms** for storing names/coords from search. If those terms resemble Google's, the whole restaurant table is non-compliant
- 25k service calls/day shared across all users. Per-keystroke search at 10k users breaks it
- Thin metadata (no website, so no menu-URL default for import)
- Discovery and map pins depend on whatever users happened to log

**Best if**: Apple's terms come back clean, and Dom wants a usable MVP before the FSQ pull is done. It is also the natural fallback for unseeded areas on top of Option 1.

### Shared across all options

These don't vary by seeding choice:

- **Data model: new tables, the same style as today.** Separate tables with GSIs, no single-table design, because the repo has none and mixing styles costs more than it saves:
  - `restaurants`: PK `restaurantId` = `fsq_place_id` or a uuid for user-added. Has `appleId?` and a geohash GSI
  - `dishes`: PK `restaurantId`, SK `dishId`. Carries `nameKey`, `aliases[]`, `source`, `confirmations`, `lastSeenAt`, `createdBy`
  - `visits`: PK `visitId`. GSI on `restaurantId` + `visitedAt`. Carries privacy, notes, restaurant axes, and diners
  - `visit-participants`: a straight copy of the `cook-participants` shape
  - `dish-ratings`: PK `visitId`, SK `dishId#userId`. Carries score, note, chips, privacy (inherited from the visit). GSI `userId` + `ratedAt`
  - `user-dish-stats` / `user-restaurant-stats`: PK `userId`, SK `dishId` / `restaurantId`. Holds `sum`, `count`, `last`, `privacy`, written on each rating. "Which rolls do I like here" = one query on `userId` + `begins_with(restaurantId#)` (needs SK `restaurantId#dishId`)
  - `dish-stats` / `restaurant-stats`: public aggregates, so seed-owned directory rows are never mutated
- **Aggregation: per-user first, then across users.** On each write, update the user's stats row with `ADD sum/count`. Then recompute the item's global aggregate from the stats rows (`Query` by item on a GSI), using each user's mean. This avoids the regular-dominates problem. It is recompute-from-rows like `cook-aggregates.js`, but on bounded per-user rows, not every event.
  - Friends view is computed at read time: friend list (small) × stats rows, filtered by privacy
  - The global view gets a Bayesian prior (e.g. m=3 ratings at the metro mean) for ranking only, with raw mean and count shown
- **Privacy**: per-user default (in profile), overridable per visit. Dish ratings inherit the visit's privacy. `public` feeds global, `friends` feeds friends + the user, `private` feeds only the user. Dish rows are always public. The existing `public|friends|private` gate logic and blocks filtering carry over.
- **Scale**: store integers 1–10 and render as 5 stars with halves. New axes module; do not extend `COOK_AXES` (1–5, recipe-specific).
- **Groups v1 = a lens over friends.** A `groups` table (PK `groupId`) plus `group-members` (PK `groupId`, SK `userId`, GSI by user). Members must be accepted friends. Groups filter the map, discovery and aggregates. There is no `group` privacy level in v1, since that adds a branch to every gate. Revisit if Dom wants crew-only ratings.
- **Community items**: research §5 as written. Confirmation = a distinct user rating or re-importing the dish. `reports-add` gains `restaurant` and `dish` refTypes. Admin merge (loser becomes an alias, ratings repoint) waits until reports actually come in.
- **Menu import** reuses the `recipes-import-url` / `-text` flow plus an S3 presigned upload for photos. It is gated on the 20-photo Haiku 5.5 eval. **It does not touch `shared/anthropic.js` in this epic's early slices**: another change is in flight there, and the model bump is its own `/fix`.

---

## Phase 3: Recommendation

**Option 1 (own the directory via the FSQ seed), with Option 3's MapKit search added later as the unseeded-area fallback once Apple's terms are read.**

Why:
- The core moment is GPS at the table, and "nearby by geohash" is exactly what Option 1 does well. Cross-metro text search is a rare path.
- It has no unresolved licence risk. Option 3 hinges on terms nobody has read.
- Option 2's wins (instant client search, lower DynamoDB cost) solve problems we don't have yet at <100 users. Keep it as the upgrade path if search latency hurts.

The recommendation depends on three gates, which should be cleared as spikes before `/plan` locks the slices:
1. **FSQ pull of Dom's first metro** (which metro is unknown). Check access-token friction, row count, and by-eye coverage against Google Maps for 20 places Dom knows. If coverage is thin, switch the seed to Overture; the design stays the same.
2. **Apple Developer Agreement + MapKit JS terms read.** This decides whether Option 3's fallback is allowed and confirms that showing FSQ pins on MapKit JS is fine. The fallback is MapLibre + Protomaps.
3. **Haiku 5.5 20-photo menu eval.** This gates only the menu-import slice, not the MVP.

### Proposed epic slicing

Each slice ships alone and is usable. Slices 1–3 are the MVP that answers "which rolls did I like".

| # | Feature | Depends on | Notes |
|---|---|---|---|
| 0 | Spikes: FSQ metro pull, Apple terms, Haiku eval | — | Docs only; Haiku eval only blocks #8 |
| 1 | Restaurant directory: table, seed script, `/restaurants/nearby`, `/search`, `/add` (user-added, fuzzy dedupe) | 0 (FSQ) | No UI beyond a picker |
| 2 | Visits + my dish ratings: log a visit, add a dish inline, rate dishes 1–10 with sentiment-first UX, notes, privacy; restaurant page showing **my** dishes sorted by score; hide recipes in nav | 1 | **The MVP.** Probably the largest slice; split backend/frontend PRs per `pr-sizing.md` |
| 3 | Restaurant axes + per-visit overall; my restaurant list | 2 | Small |
| 4 | Aggregates: per-user stats rows, global + friends views (Me / Friends / Everyone) | 2 | Includes the Bayesian rank value |
| 5 | Map (MapKit JS): my places + friends' places, filters | 4, 0 (Apple) | |
| 6 | Discovery: friends' loves/hates, global top nearby, feed of friend visits | 4 | Extends `friends-feed` |
| 7 | Groups as a lens | 4 | |
| 8 | Menu import (photo/URL/PDF) | 2, 0 (Haiku), anthropic.js change landed | Reuses the recipe import pipeline |
| 9 | Community hardening: confirmations display, report refTypes, admin merge | 2 | Merge tool only when needed |

### Decisions (Dom, 2026-12-14)

- **Metros: lazy, not pre-seeded.** Charlotte first, all major metros eventually. Restaurant data loads for an area the first time a user searches or opens the map there, and refreshes to the newest source data. No manual per-metro seed runs. This moves Option 1 toward on-demand: load a geohash cell from the newest FSQ OS release on first request, re-pull stale cells when a new release lands. Open: FSQ OS release cadence, and whether a cell can be pulled from the release without a full-metro download.
- **Ratings are scores, shown as stars.** No love/like/meh/hate tags. Stored as an integer 1–10, rendered as half-stars out of 5. Applies to dishes and every restaurant axis.
- **Speed and crowd are rated like the other axes.** Star ratings that count toward the overall restaurant score; the rater decides what a good crowd is.
- **Every rating feeds the global aggregate, whatever its privacy.** Privacy controls attribution, not counting: `public` shows your name, ratings and notes to everyone; `friends` shows them to friends; `private` shows them to no one, but the score still counts anonymously toward friends and global averages. Notes never surface without attribution permission. Supersedes the brainstorm proposal of public-only global aggregates.
- Dish rows always public (proposed; not objected to).

---

Brainstorm saved: docs/features/dining-pivot/BRAINSTORM.md
Recommendation: Option 1 — Own the directory (FSQ seed → DynamoDB), with MapKit search as a later fallback
Next: /plan dining-pivot — I'll use this doc as context

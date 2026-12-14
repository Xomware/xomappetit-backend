# DynamoDB Schema — Xom Appétit

> Logical table names below. Deployed names are prefixed with `xomappetit-`
> (e.g. `recipes` → `xomappetit-recipes`). Table names reach each Lambda via
> `*_TABLE_NAME` environment variables (Terraform-managed in
> [`xomappetit-infrastructure`](https://github.com/Xomware/meals-infrastructure)).

The data model has two core entities:

- **Recipe** — the durable definition of a dish (ingredients, steps, macros, privacy).
- **Cook** — one logged instance of *making* a recipe, with its own per-axis
  ratings and a chef/diner participant list. Recipe rating aggregates are
  **re-derived from both cooks and direct ratings** (see
  `shared/cook-aggregates.js`) — every cook's rating plus any direct
  `/recipes/rate` rating is pooled into the recipe card's averages. A single
  recompute owns those columns, so the two rating paths never clobber.

Everything else (likes, comments, friendships, blocks, notifications, reports)
hangs off those two. User identity/profiles live in the shared **xomware-users**
service — these tables only ever store the Cognito `sub` (`userId`).

---

## Recipes & cooking

### `recipes`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| recipeId | String | **PK** | uuid |
| authorUserId | String | | Cognito sub of the author |
| authorHandle | String\|null | | denormalized handle (may be null; resolve via users service) |
| name | String | | |
| description | String | | |
| timeMinutes | Number | | |
| servings | Number | | 1–50 |
| difficulty | Number | | 1–5 (legacy `Easy`/`Medium`/`Hard` migrated on read) |
| proteinSource | String | | free-text, legacy/search |
| proteinTypes | List\<String\> | | enum, auto-detected from ingredients |
| tags | List\<String\> | | enum (see `shared/ingredients.js` `TAGS`) |
| ingredients | List\<Map\> | | `{ name, amount, unit }`; `amount`/`unit` may be null |
| instructions | List\<Map\> | | `{ text, ingredientIndexes[] }` ordered steps |
| macros | Map | | `{ calories, protein, carbs, fat }` |
| macrosScope | String | | `per-recipe` \| `per-serving` |
| privacy | String | | `public` \| `friends` \| `private` |
| cookCount | Number | | derived from cooks |
| avgRating / ratingCount | Number\|null / Number | | derived from cooks |
| spicinessAvg / spicinessCount | Number\|null / Number | | derived from cooks |
| sweetnessAvg / sweetnessCount | Number\|null / Number | | derived from cooks |
| saltinessAvg / saltinessCount | Number\|null / Number | | derived from cooks |
| richnessAvg / richnessCount | Number\|null / Number | | derived from cooks |
| createdAt / updatedAt | String | | ISO 8601 |

**GSI `author-index`** — PK `authorUserId`, SK `createdAt`. Lists one author's
recipes newest-first (used by `/recipes/list` and the friends feed).

> **Back-compat:** legacy ingredients were `List<String>`; legacy `quantity` is
> read as `amount`. Normalizers in `shared/ingredients.js` coerce on read; new
> writes always use the structured shape.

### `cooks`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| cookId | String | **PK** | uuid |
| recipeId | String | | |
| cookedAt | String | | ISO 8601 (caller-supplied or now) |
| chefs | List\<String\> | | userIds who cooked it (caller by default) |
| diners | List\<String\> | | userIds who ate it |
| notes | String | | |
| photoUrl | String | | |
| rating / spiciness / sweetness / saltiness / richness | Number\|null | | each 1–5 |
| loggedByUserId | String | | who recorded the cook |
| createdAt / updatedAt | String | | ISO 8601 |

**GSI `recipe-index`** — PK `recipeId`, SK `cookedAt`. All cooks of a recipe;
powers aggregate recompute and the recipe's cook history.

### `cook-participants`
One row per (user, cook) — the join that answers "what has this user cooked?".
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| userId | String | **PK** | participant |
| cookedAtCookId | String | **SK** | `${cookedAt}#${cookId}` (sorts by recency) |
| cookId | String | | |
| recipeId | String | | |
| role | String | | `chef` \| `diner` (chef wins on dedupe) |
| cookedAt | String | | ISO 8601 |

---

## Dining

Restaurants come from [Overture Maps Places](https://docs.overturemaps.org/guides/places/),
built monthly into geohash-5 tiles by `scripts/build-tiles.py` and loaded into
DynamoDB lazily by `shared/tiles.js`. See
[docs/features/dining-pivot/PLAN.md](./docs/features/dining-pivot/PLAN.md).

### Tiles bucket (`TILES_BUCKET`)
| Key | Contents |
|-----|----------|
| `tiles/latest.json` | `{ "release": "<overture release>" }`, written last |
| `tiles/<release>/index.json` | sorted list of every gh5 that has a tile |
| `tiles/<release>/<gh5>.json` | `[{ id, name, category, address, city, region, postcode, website, phone, lat, lng }]` |

### `restaurants`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| restaurantId | String | **PK** | `ov_<overtureId>` or `u_<uuid>` |
| name / nameKey | String | | `nameKey` = lowercase, accents stripped, non-alphanumerics → single space (`shared/names.js`) |
| category | String\|null | | Overture `basic_category`, or free text for user-added |
| address / city / region / postcode | String\|null | | |
| website / phone | String\|null | | |
| lat / lng | Number | | |
| gh5 | String | | geohash precision 5 (~4.9 × 4.9 km) |
| source | String | | `overture` \| `user` |
| release | String | | Overture release the row came from (overture rows only) |
| createdByUserId | String | | user-added rows only |
| createdAt / updatedAt | String | | ISO 8601 |

**GSI `gh5-index`** — PK `gh5`. All restaurants in a cell. Overture rows whose
`release` is older than the cell's are places that dropped out of the data;
they are hidden from listings but kept so existing visits still resolve.

### `cells`
PK `gh5`. Attrs: `release`, `count`, `loadedAt`. A cell is (re)loaded from its
tile when the row is missing or `release` differs from `tiles/latest.json`.
Cells with no places still get a row with `count: 0`.

### `dishes`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| dishId | String | **PK** | `d_` + first 20 hex of sha1(`restaurantId|nameKey`) — exact-name dedupe per restaurant |
| restaurantId | String | | |
| name / nameKey | String | | |
| description | String | | optional |
| price | Number | | optional |
| createdByUserId | String | | |
| createdAt | String | | ISO 8601 |

**GSI `restaurant-index`** — PK `restaurantId`, SK `nameKey`. Dishes are always public.

### `visits`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| visitId | String | **PK** | uuid |
| userId | String | | owner |
| restaurantId | String | | fixed after creation |
| visitedAt | String | | ISO 8601 (caller-supplied or now) |
| ratings | Map | | `{ food, service, speed, crowd, vibe, value }`, each integer 1–10 or null |
| overall | Number\|null | | mean of the non-null axes |
| notes | String | | ≤2000 |
| privacy | String | | `public` \| `friends` \| `private` — who sees the visit, not whether it counts in scores |
| dishRatings | List\<Map\> | | `{ dishId, name, score (1–10), notes }` |
| createdAt / updatedAt | String | | ISO 8601 |

**GSI `user-index`** — PK `userId`, SK `visitedAt`. **GSI `restaurant-index`** — PK `restaurantId`, SK `visitedAt`.

### `user-scores`
One user's rollup of their own visits to a restaurant or dish. PK `userId`, SK
`targetKey` (`R#<restaurantId>` \| `D#<dishId>`). Attrs: `restaurantId`,
`dishId` (dish rows), `mean` (null if no visit rated an axis), `count` (visits),
`lastAt`, `axes` (restaurant rows: per-axis means), `updatedAt`.

**GSI `target-index`** — PK `targetKey`, SK `userId`. Every rater of a target.

### `scores`
Global rollup per target over `user-scores`. PK `targetKey`. Attrs: `raters`,
`mean` (mean of per-user means, so each user counts once), `bayes`
(`(5 × 6.5 + n × mean) / (5 + n)`), `axes` (`{ <axis>: { raters, mean } }`,
restaurants only), `restaurantId`, `dishId`, `updatedAt`.

Every visit write, edit and delete re-derives the writer's `user-scores` rows for
the restaurant and each touched dish, then the `scores` rows for those targets
(`shared/rollups.js`). API responses withhold a friends or global `mean`,
`bayes` and rater count (returned as `raters: 0`) below 3 raters, and an axis mean below 3 raters of that axis, so a private
rating can't be read back out of a tiny average (`shared/scores.js`).

### `groups`
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| groupId | String | **PK** | uuid |
| name | String | | 1–60 chars |
| ownerId | String | | |
| memberIds | List\<String\> | | includes the owner, max 50; source of truth for membership |
| version | Number | | bumped on every write; writes are conditional on it (`shared/groups.js`) |
| createdAt / updatedAt | String | | ISO 8601 |

### `group-members`
PK `userId`, SK `groupId`. Attrs: `joinedAt`. Index of "my groups"; written
after the group row, so readers check `memberIds` on the group.

---

## Social engagement

### `recipe-ratings`
Direct per-user rating of a recipe (one upserted row per user). PK `recipeId`,
SK `userId`. Attrs: `rating`, `spiciness`, `sweetness`, `saltiness`, `richness`
(each 1–5), `updatedAt`. These rows are **pooled with cook ratings** by
`recomputeRecipeAggregates` into the recipe's aggregate columns.

### `recipe-likes`
PK `recipeId`, SK `userId`. Attrs: `createdAt`. Like is a toggle; `likeCount`
is computed by querying this partition.

### `recipe-comments`
PK `recipeId`, SK `commentId` (uuid). Attrs: `userId`, `text` (≤2000), `createdAt`.
Per-recipe thread, listed oldest-first.

### `cook-comments`
PK `cookId`, SK `commentId` (uuid). Attrs: `userId`, `text` (≤2000), `createdAt`.
Per-cook thread; visibility mirrors the parent recipe's privacy.

---

## Graph & messaging

### `friendships`
Two rows per friendship (one each direction) so either side can query its own
partition.
| Attribute | Type | Key | Notes |
|-----------|------|-----|-------|
| userId | String | **PK** | owner of this row |
| friendUserId | String | **SK** | the other person |
| status | String | | `pending` \| `accepted` |
| createdAt | String | | request time |
| acceptedAt | String | | set when accepted |

**GSI `friend-index`** — PK `friendUserId`, SK `userId`. Lets a user find
incoming requests (rows where they are the *target*).

### `blocks`
PK `userId`, SK `blockedUserId`. Attrs: `blockedAt`. Blocking also tears down any
existing friendship in both directions. Block lists filter the public feed,
search, and friend feed (`shared/blocks.js`).

### `notifications`
PK `userId` (recipient), SK `sortKey` = `${createdAt}#${notifId}` (newest-first).
| Attribute | Type | Notes |
|-----------|------|-------|
| notifId | String | uuid |
| type | String | `friend_request` \| `friend_accept` \| `recipe_liked` \| `comment_added` |
| actorUserId | String | who triggered it |
| refType / refId | String | `recipe` \| `cook` \| `friend` + target id |
| meta | Map | optional context |
| read | Boolean | |
| createdAt | String | ISO 8601 |
| ttl | Number | epoch seconds; expires after `NOTIFICATIONS_RETENTION_DAYS` (default 90) |

Writes are best-effort (`shared/notifications.js` never throws into the caller),
and self-notifications are suppressed.

### `reports`
PK `userId` (reporter), SK `sortKey` = `${createdAt}#${reportId}`. Attrs:
`refType` (`user`\|`recipe`\|`cook`\|`comment`), `refId`, `reason` (≤500),
`createdAt`, `ttl` (90-day expiry). Write-only in v1 — moderation UI is future work.

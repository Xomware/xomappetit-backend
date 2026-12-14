# Plan 2: Groups + Menu Import

Status: Ready (2026-12-14). Follows [PLAN.md](./PLAN.md), which is live. Same conventions: all POST, JSON body, caller = JWT `sub`, Score shape `{ mean|null, raters, bayes? }` with `mean: null, raters: 0` below `MIN_RATERS = 3`.

## Groups

A named crew (e.g. "sushi crew") whose members see a shared leaderboard. Members must be friends with whoever adds them. Group scores follow the same rules as everyone else: every member's score counts, the ≥ 3-rater gate applies, and visits are shown only where `canSeeVisit` allows.

### Tables (`xomappetit-` prefix, PAY_PER_REQUEST)

| Table | Keys | GSIs | Notes |
|---|---|---|---|
| `groups` | PK `groupId` | — | name (1–60 chars), ownerId, memberIds (List, includes owner, max 50), createdAt, updatedAt |
| `group-members` | PK `userId`, SK `groupId` | — | One row per membership, for "my groups". joinedAt |

### Routes

| Route | Body | Returns |
|---|---|---|
| `/groups/create` | `{ name, memberIds: string[] }` | 201 `{ group }`; each memberId must be the caller's friend and not blocked |
| `/groups/list` | `{}` | `{ groups: [{ groupId, name, ownerId, memberCount }] }` for the caller |
| `/groups/get` | `{ groupId, lat?, lng? }` | Members only. `{ group, members: string[], restaurants: [{ restaurant, score, distanceM? }], dishes: [{ dish, restaurant, score }], recentVisits }`; restaurants and dishes ranked by bayes over members' `user-scores`, gated at 3 raters; if lat/lng given, restaurants limited to the 9 nearby gh5 cells; top 50 each |
| `/groups/edit` | `{ groupId, name?, addIds?, removeIds? }` | Owner only. `{ group }` |
| `/groups/leave` | `{ groupId }` | `{ ok: true }`; owner leaving deletes the group |
| `/groups/delete` | `{ groupId }` | Owner only. `{ ok: true }` |

## Menu import

The user gives a photo of the menu or a menu URL. The server returns draft dishes; the client shows them for review and saves the chosen ones through the existing `/dishes/add` with `names`.

| Route | Body | Returns |
|---|---|---|
| `/dishes/import` | `{ restaurantId, image?: { mediaType: 'image/jpeg'\|'image/png'\|'image/webp', data: base64 }, url?: string }` | `{ dishes: [{ name, description?, price? }], source: 'jsonld'\|'llm' }` |

- Exactly one of `image` / `url`. Image ≤ 4 MB decoded; the client resizes to ≤ 1600 px long edge, JPEG quality 0.8, before upload.
- URL path: fetch the page (reuse `recipes-import-url`'s fetch limits), try schema.org `Menu`/`MenuSection`/`MenuItem` JSON-LD first; if none, send stripped page text to Claude. PDF URLs go to Claude as a document block.
- Model: `claude-haiku-5-5` through `shared/anthropic.js` (extend it for image/document content blocks). Must finish inside API Gateway's 29 s limit; cap output at 200 dishes.
- Dedupe draft names against the restaurant's existing dishes by `nameKey`; mark `exists: true` instead of dropping.

## Slices

| # | Repo | PR |
|---|---|---|
| 1 | infrastructure | `groups`, `group-members` tables; 7 Lambdas + routes (`groups-*`, `dishes-import` at 512 MB, 29 s timeout); env `GROUPS_TABLE_NAME`, `GROUP_MEMBERS_TABLE_NAME` |
| 2 | backend | Groups routes + tests |
| 3 | backend | Menu import + tests (stacked on 2) |
| 4 | frontend | Groups pages (list, create from friends, group leaderboard, edit/leave) |
| 5 | frontend | "Import menu" on the place page: camera/photo or URL, review list with checkboxes, save via `/dishes/add` (stacked on 4) |

## Verification

Live: create a group with real users via Lambda invoke, `groups/get` returns gated scores; `dishes/import` on a real Charlotte restaurant menu URL and one menu photo returns sensible dishes under 29 s.

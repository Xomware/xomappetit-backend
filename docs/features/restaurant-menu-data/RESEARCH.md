# Research: Restaurant and Menu-Item Data Sources

**Date**: 2026-12-14
**Decision it informs**: `/brainstorm` for the Xom Appétit pivot to a Beli-style restaurant and dish rating app. It covers where restaurant records come from, where menu items come from, and which map to use.
**Status**: Complete. Two items are unverified and listed under Open Questions.

All prices and terms below were read from first-party pages on 2026-12-14 unless marked otherwise.

## Question

Where should Xom Appétit get (a) restaurant/place records it can store and show on a map, and (b) menu items users can rate 1–10? What does each option cost at ~100 and ~10k users, and what do the terms let us store?

## Headline facts

- **No place API returns structured menu items.** Google, Yelp, Apple and OSM return no dishes. Foursquare returns a menu *URL* on a Premium field.
- **Google's terms rule it out as the system of record.** Only `place_id` may be stored indefinitely. Lat/lng may be cached for at most 30 days. Names and addresses may not be saved, and Places content may not be shown on a non-Google map.
- **Yelp is out.** Content may not be stored beyond 24 hours, and the cheapest plan is $229/month.
- **Every live menu API is either dead, chain-only, or bans caching.**
- **LLM extraction is cheap.** On Claude Haiku 5.5, one menu photo costs roughly $0.001–0.002.
- **The backend's recipe-import code is ~70% reusable for menu extraction.**

---

## Findings

### 1. Place-data APIs

#### Option A: Google Places API (New)

- **Coverage**: best-in-class for US restaurants (no source quantifies this; it is the common view).
- **Menus**: none. The Place resource has no menu-items or menu-URL field. Its menu-related fields are booleans: `menuForChildren`, `servesDessert`, `servesCocktails` and similar ([Place reference](https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places), updated 2026-12-11).
- **Pricing** ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing)). Each SKU has its own free cap; they are not pooled.

  | SKU | Free / month | First-tier price |
  |---|---|---|
  | Autocomplete Requests | 10,000 | $2.83 per 1k |
  | Autocomplete Session Usage | unlimited | — |
  | Place Details Essentials (IDs Only) | unlimited | — |
  | Place Details Essentials | 10,000 | $5 per 1k |
  | Place Details Pro (`displayName` lives here) | 5,000 | $17 per 1k |
  | Place Details Enterprise (`websiteUri` lives here) | 1,000 | $20 per 1k |
  | Text/Nearby Search Pro | 5,000 | $32 per 1k |
  | Dynamic Maps (Maps JS) | 10,000 | $7 per 1k |

  Which field falls in which SKU comes from the [data-fields page](https://developers.google.com/maps/documentation/places/web-service/data-fields) (updated 2026-11-19). Prices beyond the first tier were not checked.
- **Storage** ([Places policies](https://developers.google.com/maps/documentation/places/web-service/policies)):
  - "You can therefore store place ID values indefinitely."
  - Lat/lng may be cached "for up to 30 consecutive calendar days".
  - Customers may not "copy and save business names, addresses, or user reviews".
  - The [GMP Terms](https://cloud.google.com/maps-platform/terms) (last modified 2026-08-26) add "No Caching" (§3.2.3(b)) and "No Creating Content From Google Maps Content" (§3.2.3(c)).
- **Map display**: Terms §3.2.3(e), "No Use With Non-Google Maps": customers will not "display or use Places content on a non-Google Map".
- **Attribution**: show the Google Maps logo (16–19dp), any third-party attributions, and author credit on reviews and photos, with a link via `googleMapsUri`.
- Pros: best search UX and freshness. Place IDs are free to store.
- Cons:
  - We can't keep our own restaurant table with names and coordinates, so every feed row, map pin and list needs a fresh Pro-SKU call.
  - We'd be locked to the Google map.
  - Map loads cost money at 10k users (see the cost section).
- Xomware fit: poor as the system of record. It is usable only as a search box that resolves to a `place_id`, and even then any pin must sit on a Google map.

#### Option B: Yelp Places API (formerly Fusion)

- **Pricing** ([plans](https://business.yelp.com/data/resources/pricing/)). Every plan has a 30-day trial with 5,000 free calls, and signup requires a business email.

  | Plan | Monthly | Extra 1k calls |
  |---|---|---|
  | Base | $229 | $5.91 |
  | Enhanced | $299 | $6.57 |
  | Premium | $643 | $14.13 |

  - Yelp's separate Data Licensing product lists "Popular items & pricing" in its Enhanced tier, "starting @ $0.06 / location". It is sales-led.
- **Menus**: no menu fields in the API ([intro](https://docs.developer.yelp.com/docs/places-intro)). The licensed "Popular items" is the closest thing to dish data, at contact-sales pricing.
- **Storage** ([API Terms](https://terms.yelp.com/developers/api_terms/), updated 2026-09-22):
  - No storing "any portion of the Yelp Content for a period longer than twenty-four (24) hours", except "Yelp business IDs which you may use solely for back-end matching purposes".
  - No using it "to update or create your own database of business listing information".
  - Yelp geocodes may not be contributed to OSM or other open-source maps.
- Cons: the $229/month floor, the 24-hour cap, and a ban on building our own listing DB.
- Xomware fit: none.

#### Option C: Foursquare Places API, plus Foursquare Open Source Places (FSQ OS Places)

- **API pricing** ([pricing](https://foursquare.com/pricing/)): "up to 10,000 free calls on Pro endpoints". Pro then costs $15 CPM from 501–100k calls, and Premium costs $18.75 CPM from the first call.
- **Menus**: `menu` ("A menu URL for the FSQ Place") is a Premium field. `website` is Pro. Neither returns items ([response fields](https://docs.foursquare.com/fsq-developers-places/reference/response-fields), dated 2026-02-12).
- **API storage**: the usage guidelines allow unlimited caching of the FSQ ID only. Pay-as-you-go accounts may not cache any other attribute ([usage guidelines](https://developer.foursquare.com/docs/usage-guidelines); this comes via a search summary, not a direct page read, so treat it as **unverified wording**).
- **Attribution**: "Powered by Foursquare" on screens showing Places data ([Self-Service EULA](https://foursquare.com/legal/terms/apilicenseagreement), per search summary).
- **FSQ OS Places dataset** ([access](https://docs.foursquare.com/data-products/docs/access-fsq-os-places), [schema](https://docs.foursquare.com/data-products/docs/places-os-data-schema)):
  - Apache 2.0.
  - Columns include `fsq_place_id`, name, lat/lng, address, `tel`, `website`, `instagram`, `fsq_category_labels` and `date_closed`. No menu, hours or price.
  - Access is through an Iceberg catalog in the Foursquare Places Portal with an access token (DuckDB/Spark snippets provided). A Hugging Face mirror is also listed.
  - The POI count and refresh cadence are not stated.
- Pros:
  - The open dataset can be stored, modified and shown on any map. It carries the same `fsq_place_id` the paid API uses, so we can enrich later without remapping.
  - `website` gives the menu-URL starting point for LLM extraction.
- Cons:
  - The open data has no hours or price level.
  - Freshness depends on Foursquare's release cadence, which is unknown.
  - The paid API's caching rules apply only to data pulled live.
- Xomware fit: strong. Load the user's metros into DynamoDB once, keyed by geohash.

#### Option D: Apple Maps Server API and MapKit JS

- **Free tier**: "MapKit JS provides a free daily limit of 250,000 map views and 25,000 service calls per Apple Developer Program membership" ([Maps on the web](https://developer.apple.com/maps/web/)). The Server API shares that 25,000/day pool and returns 429 when it is exhausted ([Server API docs](https://developer.apple.com/documentation/applemapsserverapi)). The membership is $99/yr (not re-verified; Dom already has one for the iOS apps).
- **Place data**:
  - The Server API `Place` has only `id`, `name`, `coordinate`, address fields, `displayMapRegion` and `alternateIds`.
  - The MapKit JS `Place` adds `pointOfInterestCategory`.
  - Neither has a website, phone or menu field ([Place](https://developer.apple.com/documentation/applemapsserverapi/place), [MapKit JS Place](https://developer.apple.com/documentation/mapkitjs/place)).
- **Storage**: Apple invites storing Place IDs: "a way for you to store and share references to places that matter to your application: the Place ID". It also says lookups "always return the most recent information" ([Place IDs](https://developer.apple.com/documentation/mapkit/identifying-unique-locations-with-place-ids)). Rules on storing names and coordinates returned by search were **not found**.
- **Map display**: nothing found that restricts non-Apple data on a MapKit JS map.
- Pros: free map tiles at a scale far above 10k users. Place IDs can be stored. The place card UI comes built in.
- Cons: thin metadata. The 25k/day service-call cap rules out per-keystroke autocomplete at 10k users.
- Xomware fit: strong as the **map layer**, weak as the data source.

#### Option E: OpenStreetMap (Overpass / Nominatim)

- **Coverage** (taginfo, 2026-12-14):
  - 1,639,715 `amenity=restaurant` objects worldwide.
  - 48.6% have `cuisine`, 23.9% `opening_hours` and 20.4% `website`.
  - Only 1.7% (27,679) carry `website:menu`.
- **Usage policies**:
  - The main Overpass instance says "Usage in commercial apps and websites is against the usage policy in pretty much all cases" and recommends regional Geofabrik dumps instead ([Overpass wiki](https://wiki.openstreetmap.org/wiki/Overpass_API)).
  - Nominatim: "an absolute maximum of 1 request per second", and auto-complete search is "strictly forbidden" ([policy](https://operations.osmfoundation.org/policies/nominatim/)).
- **License**: ODbL, share-alike. If OSM rows are merged into our restaurant table, that table may become a derivative database that must be shared under ODbL. This is an inference; get a legal read before mixing.
- Pros: free and open, and the tiles work with MapLibre.
- Cons: thin US metadata, no menus, a share-alike obligation, and live public endpoints can't be used.
- Xomware fit: weak. Overture is a cleaner open alternative.

#### Related open source: Overture Maps places

- Places come from Meta, Microsoft and others under CDLA Permissive 2.0, from Foursquare under Apache 2.0 and from AllThePlaces under CC0. Attribution is optional, apart from Foursquare's NOTICE ([attribution](https://docs.overturemaps.org/attribution/), updated 2026-05-15).
- It is a superset candidate for seeding if FSQ OS Places coverage turns out thin. Schema fields were not checked.

### 2. Menu-specific APIs

| Source | Status (2026-12-14) | Coverage | Cost | Storage |
|---|---|---|---|---|
| **OpenMenu** | Alive ([developers](https://www.openmenu.com/developers)) | Claims "550K+ menus and 25M+ items". The sandbox sample shows `fDateUpdated: 2010-03-24`, so freshness is unknown | Free 100 calls/day. Starter $39/mo (5k/day). Growth $99/mo (50k/day) | [API TOS](https://www.openmenu.com/tos-api.php): "Caching is only allowed with expressed written permission". Unusable without a deal |
| **Spoonacular menu items** | Alive ([docs](https://spoonacular.com/food-api/docs)) | "over 115,000 menu items from over 800 fast food and chain restaurants". Chains only | Free 50 points/day (backlink required). Cook $29/mo ([pricing](https://spoonacular.com/food-api/pricing)) | Not checked |
| **Documenu** | **Appears dead**: documenu.com redirects to a `ww547.documenu.com/?tkn=…` parked-domain URL returning 401 (probed 2026-12-14) | — | — | — |
| **MenuSpring** | **Not found.** DNS resolves but HTTP and HTTPS connections fail. Search found no API | — | — | — |
| **Zomato** | No public API. developers.zomato.com redirects to a "POS Integration API" for restaurants pushing menus to Zomato ([page](https://www.zomato.com/developer/integration/)) | India-focused | — | — |
| **Toast** | Merchant-authorized only. Either a restaurant employee creates "standard API access" credentials, or a certified Integration Partner is connected by the restaurant ([Toast support](https://support.toasttab.com/en/article/Standard-API-Access?lang=en_US), [partner overview](https://doc.toasttab.com/doc/devguide/apiPartnerIntegrationOverview.html)) | Only restaurants that opt in | Partner program | — |
| **Square** | Merchant OAuth only: "obtain permission from Square sellers to access specific types of resources" ([OAuth](https://developer.squareup.com/docs/oauth-api/overview)) | Only sellers that opt in | — | — |
| menuapi.xyz | Surfaced by search ("350,000 restaurant menus in the US"). **Not evaluated; unknown** liveness, cost and terms | — | — | — |

Conclusion: no live API delivers independent-restaurant menus we can store. Spoonacular covers chains only. OpenMenu forbids caching without a written deal.

### 3. Scraping restaurant sites and aggregators

- **Grubhub** terms forbid access "with any robot, spider, web crawler, extraction software, automated process… to scrape, copy, and/or monitor any portion of the Platform" ([terms](https://www.grubhub.com/legal/terms-of-use)). Its robots.txt also disallows `/restaurant/*/menu-item/*`.
- **Square** (which covers Square Online ordering pages) forbids accessing "any material… on any Square system using any manual process or robot, spider, scraper" ([general terms](https://squareup.com/us/en/legal/general/ua)).
- **DoorDash**:
  - Its AU consumer terms carry the same robot/spider/scrape clause ([AU terms](https://help.doordash.com/es-us/consumers/article/consumer-terms-and-conditions-au-english)).
  - The US text was not retrieved. doordash.com returned 403 to curl.
  - doordash.com and ubereats.com both returned nothing for robots.txt to a plain client, which points to bot protection.
- **Uber Eats**: terms page returned 406. Wording is **unknown**.
- **Toast** (`toasttab.com`): robots.txt disallows only account, auth and receipt paths, so it does not block ordering pages. The terms page returned 403, so ToS wording is **unknown**.
- **Legal backdrop** (US, not legal advice):
  - In *hiQ v. LinkedIn*, the scraper won on the CFAA question but lost on breach of contract. It ended in a permanent injunction ([Goldman](https://blog.ericgoldman.org/archives/2023/03/after-hiq-labs-is-scraping-public-data-legal-guest-blog-post.htm)).
  - In *Meta v. Bright Data* (N.D. Cal., Jan 2024), logged-off scraping of public data was held not to breach Meta's terms ([TechCrunch](https://techcrunch.com/2024/01/24/court-rules-in-favor-of-a-web-scraper-bright-data-which-meta-had-used-and-then-sued)). Commentators call its reach unsettled.
- **Reliability**: aggregators sit behind bot protection, and menu prices on delivery apps are often marked up relative to in-store prices (unverified; common report). Breakage would be constant.
- **A restaurant's own website** is different in kind. It is public, and the owner publishes it to be read.
  - Fetching one page when a user submits it is the same pattern `recipes-import-url` already uses.
  - Bulk crawling is a different risk profile from that.
- **Verdict**: don't scrape aggregators. A user-initiated fetch of a restaurant's own menu URL is reasonable.

### 4. Community-sourced items plus LLM extraction

#### What the backend already has

| File | Reusable as-is | Needs changing |
|---|---|---|
| `shared/anthropic.js` | `callClaude` sends `content: prompt` verbatim, so passing an array of `image`/`document` blocks already works. `extractJson` handles fenced or noisy output | `DEFAULT_MODEL` is `claude-haiku-4-5-20251001`. Its retirement is "Not sooner than October 15, 2026", a date already past ([deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)), and it costs 10x Haiku 5.5 |
| `functions/recipes-import-url` | `fetchWithLimit` (800KB cap, 12s timeout, browser UA), `htmlToVisibleText`, and the "JSON-LD first, Claude fallback" flow | Swap Recipe for Menu in the JSON-LD finder. Add a menu draft schema and sanitizer in place of `recipe-draft`. Accept `application/pdf` (it currently rejects non-HTML) |
| `shared/recipe-jsonld.js` | The island regex, the `@graph`/array walker in `findRecipeNode`, and `clean()` | Mapping becomes `Menu → hasMenuSection[] → hasMenuItem[]` (`name`, `description`, `offers.price`) |
| `functions/recipes-import-text` | The pattern carries over unchanged for pasted menu text | New prompt only |

New pieces are needed for photos. API Gateway/Lambda payload limits make S3 the place to upload: the client uploads to S3 via a presigned PUT, then a Lambda reads the object and sends base64 (or a presigned `url` source, which the vision docs show) to Claude.

#### How common is schema.org Menu JSON-LD?

- **Web Data Commons** (Restaurant class, September 2020 Common Crawl extraction, 44,486 hosts; [stats](https://webdatacommons.org/structureddata/schemaorgtables/)):
  - 18.66% of hosts set `menu` and 7.03% set `hasMenu`. These are usually a URL string.
  - 0.00% have `hasMenuSection` or `menuSection`.
  - So structured item markup is close to absent across the web. The data is six years old, but nothing suggests it has grown.
- **Own sample** (2026-12-14, ~25 US restaurant pages):
  - Only **BentoBox-hosted** sites emitted full `Menu`/`MenuSection`/`MenuItem` JSON-LD: Union Square Cafe `/menus/` (179 items), Lilia `/menu/` (153) and Pizzeria Mozza `/menu/` (39). Their homepages carry only `FoodEstablishment`.
  - The other sites emitted none, or only `WebSite`/`Organization`/`LocalBusiness`: Franklin BBQ, Joe's Pizza, Balthazar, Republique, Zuni, Levain, Tartine, Russ & Daughters, Momofuku, Alinea, Howlin' Ray's and Via 313. Popmenu-hosted sites were not tested.
- **Takeaway**: a JSON-LD fast path is worth its ~40 lines, because it is free and exact on BentoBox sites. Expect the LLM path to handle most menus.

#### Claude cost per extraction

Model: **Claude Haiku 5.5** (`claude-haiku-5-5`). All current models support vision ([models](https://platform.claude.com/docs/en/about-claude/models/overview)). Prices are from the [pricing page](https://platform.claude.com/docs/en/about-claude/pricing):

| Model | Input / MTok | Output / MTok | Batch |
|---|---|---|---|
| Haiku 5.5 (prompts ≤100k tokens) | $0.10 | $0.50 | 50% off |
| Sonnet 5.5 (fallback) | $2 | $10 | — |
| Haiku 4.5 (what the code uses today) | $1 | $5 | — |

Token math comes from the [vision docs](https://platform.claude.com/docs/en/build-with-claude/vision) and [PDF docs](https://platform.claude.com/docs/en/build-with-claude/pdf-support):

- **Images**: `⌈w/28⌉ × ⌈h/28⌉` tokens. Models from Claude 4.7 on cap an image at 4,784 tokens (2,576px long edge), so a 12MP phone photo lands at about 4,784 tokens.
- **PDFs**: each page costs 1,500–3,000 text tokens plus up to 1,568 image tokens.
- **Tokenizer**: Claude 4.7+ models produce about 30% more tokens for the same text.

| Input | Input tokens (est.) | Output tokens (est., ~40 items) | Haiku 5.5 cost | Sonnet 5.5 cost |
|---|---|---|---|---|
| 1 menu photo | ~5.5k | ~2.5k | **~$0.0018** | ~$0.036 |
| Menu web page (40k chars of text) | ~13k | ~2.5k | **~$0.0026** | ~$0.051 |
| 4-page PDF | ~18k | ~4k | **~$0.0038** | ~$0.076 |

These are estimates; the real figure is in `usage` on each response. **Haiku 5.5's accuracy on dense or skewed menu photos is unverified.** Run it on 20 real photos before committing, and keep Sonnet 5.5 as a retry for low-confidence results.

### 5. Dedupe for community-entered items

These are design patterns, not sourced facts. They fit DynamoDB without a search engine.

- **Scope matching to one restaurant.** One restaurant has under ~300 items, so load them all (`PK=REST#id`, `SK begins_with ITEM#`) and fuzzy-match in Lambda memory. No OpenSearch or `pg_trgm` needed.
- **Normalize to a `nameKey`** in four steps:
  1. Lowercase, NFKD, and strip diacritics (`crème brûlée` → `creme brulee`).
  2. Strip punctuation, `&` → `and`, collapse whitespace.
  3. Drop filler tokens (`the`, `our`, `house`, `famous`, `special`, size words).
  4. Naive singularization (`tacos` → `taco`).

  Store `nameKey` and enforce exact-key uniqueness with a conditional put.
- **Fuzzy layer on insert**:
  - Character-trigram Dice or Jaro-Winkler against the restaurant's existing `nameKey`s. That is ~20 lines of stdlib JS; no dependency needed.
  - Score ≥0.92: auto-merge.
  - 0.75–0.92: show "Did you mean *Spicy Vodka Rigatoni*?" before creating.
  - Below 0.75: create a new item.
- **Aliases instead of renames.** Each item keeps `aliases[]`. A merge appends the losing name, so old ratings and search still resolve.
- **Provenance and "confirmed by N"**:
  - Items carry `source` (`user` / `photo` / `url` / `jsonld`), `createdBy`, `confirmations` (a distinct-user counter) and `lastSeenAt`.
  - Rating a dish or re-extracting a menu that contains it counts as a confirmation.
  - Show unconfirmed (N=1) items with a subtle "added by a user" tag.
  - Items with N≥3, or from `jsonld`/`url`, are treated as canonical.
- **Staleness**: re-extracting a menu sets `lastSeenAt` on matched items. Items unseen for a configurable window after a newer extraction drop to "may no longer be served"; they are not deleted, because ratings reference them.
- **Moderation**: the existing `reports-add` function and blocks pattern extend to items.

---

## Recommendation

The findings above stand on their own if Dom wants a different call. The recommended combination:

1. **Restaurant system of record: our own DynamoDB table, seeded from FSQ OS Places** (Apache 2.0) for the metros users are in. Store `fsq_place_id`, name, coordinates, address, website and category, with a geohash GSI for "near me" and in-cell name filtering.
   - Let users add missing restaurants, with the same fuzzy-dedupe approach applied to name plus geohash.
   - Optionally enrich later through the Foursquare Pro API (10k free calls/month) using the same ID.
   - Overture is the fallback seed if FSQ coverage is thin.
2. **Map: MapKit JS.** It gives 250k free views/day, and nothing found bars showing our own data on it.
   - Store an Apple Place ID alongside where available, for the native place card.
   - MapLibre plus self-hosted Protomaps tiles is the fallback if Apple's terms turn out to restrict this.
3. **Don't use Google Places or Yelp as data sources.** Their storage terms forbid the core feature, a persistent restaurant list with names on our own map.
4. **Menu items: community-first, with LLM-assisted bulk import.**
   - A user can add a single dish inline while rating it. This will be the main path.
   - "Import menu" takes a photo, a menu URL (defaulting to the restaurant's `website`) or a PDF. It runs the JSON-LD fast path first, then Haiku 5.5, and the user confirms a draft list, as recipe import does today.
   - Dedupe and "confirmed by N" as in section 5.
5. **Skip** OpenMenu (no caching), Spoonacular (chains only, optional later), aggregator scraping, and Toast/Square (merchant-auth only).
6. Housekeeping found while reading: `shared/anthropic.js` pins `claude-haiku-4-5-20251001`, which is past its earliest retirement date and costs 10x Haiku 5.5. It is worth a separate `/fix` regardless of the pivot.

### Rough monthly cost

**Assumptions:**
- Monthly active users (MAU) equals registered users.
- Each MAU averages 8 visit logs/month and 20 map loads/month.
- 0.3 menu imports per MAU per month: early users import heavily, and later most restaurants already have menus.
- The average import costs $0.003 on Haiku 5.5, and 10% retry on Sonnet 5.5 at ~$0.05.
- Restaurant search hits our own DynamoDB, not a paid API.
- AWS Lambda, DynamoDB and S3 cost is unchanged in kind and excluded.
- The Apple Developer membership is already paid.

| Line item | ~100 users | ~10k users |
|---|---|---|
| Menu extraction (Claude) | 30 imports → ~$0.25 | 3,000 imports → ~$9 + ~$15 Sonnet retries ≈ **$24** |
| MapKit JS | 2k views → $0 | 200k views/month (~7k/day vs a 250k/day cap) → $0 |
| FSQ OS Places seed | $0 | $0 (re-pull per release; compute is negligible) |
| Foursquare Pro API (optional enrichment) | $0 (under 10k free) | ~20k calls → ~$150 at $15 CPM if used. Skip unless needed |
| **Total (recommended)** | **< $1** | **~$25** (~$175 with FSQ API enrichment) |
| *Comparison: Google stack at 10k users* | ~$0 (within free caps) | 200k Dynamic Maps loads → ~$1,330 at the $7 first tier (volume tiers unverified). 80k Place Details Pro → ~$1,275 at $17. **~$2.6k/month**, and names still can't be stored |

---

## Key Links / References

- Google:
  - [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies)
  - [GMP Terms §3.2.3](https://cloud.google.com/maps-platform/terms)
  - [Pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
  - [Data-field SKUs](https://developers.google.com/maps/documentation/places/web-service/data-fields)
- Yelp: [Pricing](https://business.yelp.com/data/resources/pricing/) · [API Terms](https://terms.yelp.com/developers/api_terms/)
- Foursquare:
  - [Pricing](https://foursquare.com/pricing/)
  - [Response fields](https://docs.foursquare.com/fsq-developers-places/reference/response-fields)
  - [OS Places access](https://docs.foursquare.com/data-products/docs/access-fsq-os-places)
  - [OS schema](https://docs.foursquare.com/data-products/docs/places-os-data-schema)
- Apple: [MapKit JS limits](https://developer.apple.com/maps/web/) · [Server API](https://developer.apple.com/documentation/applemapsserverapi) · [Place IDs](https://developer.apple.com/documentation/mapkit/identifying-unique-locations-with-place-ids)
- OSM: [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) · [Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/) · taginfo API (`/api/4/tag/stats?key=amenity&value=restaurant`)
- Overture: [Attribution and licenses](https://docs.overturemaps.org/attribution/)
- Menu APIs:
  - [OpenMenu](https://www.openmenu.com/developers)
  - [OpenMenu API TOS](https://www.openmenu.com/tos-api.php)
  - [Spoonacular docs](https://spoonacular.com/food-api/docs)
  - [Spoonacular pricing](https://spoonacular.com/food-api/pricing)
  - [Toast Standard API Access](https://support.toasttab.com/en/article/Standard-API-Access?lang=en_US)
  - [Square OAuth](https://developer.squareup.com/docs/oauth-api/overview)
- Anthropic:
  - [Pricing](https://platform.claude.com/docs/en/about-claude/pricing)
  - [Models](https://platform.claude.com/docs/en/about-claude/models/overview)
  - [Vision](https://platform.claude.com/docs/en/build-with-claude/vision)
  - [PDF](https://platform.claude.com/docs/en/build-with-claude/pdf-support)
  - [Deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)
- Schema.org prevalence: [WDC schema.org tables](https://webdatacommons.org/structureddata/schemaorgtables/) (Restaurant statistics zip)
- Internal:
  - `shared/anthropic.js`
  - `shared/recipe-jsonld.js`
  - `functions/recipes-import-url/index.js`
  - `functions/recipes-import-text/index.js`
  - `functions/reports-add`

## Open Questions

- [ ] Apple's terms on storing names and coordinates returned by Maps Server API search, and on showing third-party POIs on MapKit JS. Nothing restrictive was found, but the developer agreement was not read in full.
- [ ] How FSQ OS Places access works today: is the Places Portal token free, how often are releases published, and how well does it cover the target metros? Pull one city into DuckDB and spot-check against Google Maps by eye.
- [ ] Haiku 5.5 extraction accuracy on real menu photos (skew, glare, multi-column, prices). Run a 20-photo eval before choosing between Haiku and Sonnet.
- [ ] Popmenu, Toast-site and Squarespace menu pages: do any emit `MenuItem` JSON-LD? Only BentoBox was confirmed.
- [ ] Exact Foursquare caching wording for pay-as-you-go. It matters only if the live API gets used.
- [ ] Whether ODbL share-alike would attach if OSM data were ever mixed in. Avoid mixing unless legal confirms.

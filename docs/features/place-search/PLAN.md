# Place search: radius, expand, and "name + city"

Status: Ready

## Problem

Search only covers the 9 geohash-5 cells around the phone, about 3 miles
(`functions/restaurants-nearby/index.js`). If you log a visit the morning after,
the place is out of range and there's no way to reach it. Guard and Grace
(Denver) is in the Overture data. It just isn't within those 9 cells.

## What the user gets

- The results header shows the radius: "Within 3 mi of you".
- Under the results there's an **Expand to 10 mi** button, then **25 mi**.
  A name search with no matches shows the same button.
- Typing a city after the name searches that city:
  "guard and grace denver" or "guard and grace denver co".
  The header then reads "Near Denver, CO".

## Design

**Radius.** `restaurants-nearby` takes `radiusMi` from 3, 10 or 25 (default 3).
It covers the circle with gh5 cells and drops results farther than the radius.
The cell counts are 9, about 49 and about 289. Anything past 25 mi is a city
search instead. Cell loads are lazy and cached in the cells table, so only the
first search of an area pays the S3 reads. `mapLimit` goes up for wide rings.

**City in the query.** `build-tiles.py` also writes `tiles/<release>/cities.json`,
which maps `nameKey("<city> <region>")` and `nameKey("<city>")` to
`[lat, lng, placeCount]`. Each point is the centroid of that city's food places.
The data comes from the `addresses[1].locality` / `region` columns the build
already reads. Ambiguous bare names such as "Portland" resolve to the city with
the most places. The Lambda caches the file like `latest.json`. It tries the
query's last 1–3 tokens, plus an optional 2-letter state, as a city. On a hit it
recenters there at 10 mi and filters the name on the remaining tokens. The
response gets `center: { lat, lng, label }`.

No external geocoder, no new AWS service, no per-search cost.

## Pieces

1. `cities.json` in the tile build, plus a workflow run    ~40 lines    no deps
2. `radiusMi` on restaurants-nearby, with tests           ~60 lines    no deps
3. City parsing in restaurants-nearby, with tests         ~70 lines    needs 1
4. Frontend: radius label and expand button               ~60 lines    needs 2
5. Frontend: "Near Denver, CO" header from `center`       ~20 lines    needs 3

Pieces 2 and 4 already fix "logging it the next morning". Pieces 3 and 5 add
"guard and grace denver".

## Open questions

- Are radius steps of 3 / 10 / 25 mi right?
- Should the search box suggest the city while typing? Not planned, since
  matching the typed text covers it.

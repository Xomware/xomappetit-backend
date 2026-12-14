#!/usr/bin/env python3
"""Build geohash-5 restaurant tiles from the newest Overture Maps places release.

Writes <out>/tiles/<release>/<gh5>.json, index.json (every gh5 with a tile) and
tiles/latest.json. With --bucket, uploads the release directory first and
latest.json last, so Lambdas never see a release whose tiles are half-written.
See docs/features/dining-pivot/PLAN.md.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import tempfile
import urllib.request
from collections import defaultdict
from pathlib import Path

import duckdb

OVERTURE_LIST = "https://overturemaps-us-west-2.s3.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"
CONTIGUOUS_US = (-124.85, 24.40, -66.88, 49.39)  # xmin, ymin, xmax, ymax
BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"


def newest_release() -> str:
    with urllib.request.urlopen(OVERTURE_LIST, timeout=30) as resp:
        listing = resp.read().decode()
    releases = re.findall(r"<Prefix>release/([^/<]+)/</Prefix>", listing)
    if not releases:
        raise RuntimeError("no Overture releases found")
    return max(releases)


def geohash(lat: float, lng: float, precision: int = 5) -> str:
    lat_rng, lng_rng = [-90.0, 90.0], [-180.0, 180.0]
    out, ch, bit, even = [], 0, 0, True
    while len(out) < precision:
        rng, val = (lng_rng, lng) if even else (lat_rng, lat)
        mid = (rng[0] + rng[1]) / 2
        if val >= mid:
            ch = (ch << 1) | 1
            rng[0] = mid
        else:
            ch <<= 1
            rng[1] = mid
        even = not even
        bit += 1
        if bit == 5:
            out.append(BASE32[ch])
            ch, bit = 0, 0
    return "".join(out)


def query_places(release: str, bbox: tuple[float, float, float, float]):
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
    xmin, ymin, xmax, ymax = bbox
    return con.execute(
        f"""
        SELECT
            id,
            names.primary AS name,
            basic_category AS category,
            addresses[1].freeform AS address,
            addresses[1].locality AS city,
            addresses[1].region AS region,
            addresses[1].postcode AS postcode,
            websites[1] AS website,
            phones[1] AS phone,
            (bbox.ymin + bbox.ymax) / 2 AS lat,
            (bbox.xmin + bbox.xmax) / 2 AS lng
        FROM read_parquet('s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/*',
                          hive_partitioning = false)
        WHERE bbox.xmin >= ? AND bbox.xmax <= ? AND bbox.ymin >= ? AND bbox.ymax <= ?
          AND list_contains(taxonomy.hierarchy, 'food_and_drink')
          AND operating_status IS DISTINCT FROM 'permanently_closed'
          AND names.primary IS NOT NULL
        """,
        [xmin, xmax, ymin, ymax],
    )


def build(release: str, bbox: tuple[float, float, float, float], out: Path) -> int:
    cur = query_places(release, bbox)
    cols = [d[0] for d in cur.description]
    cells: dict[str, list[dict]] = defaultdict(list)
    while rows := cur.fetchmany(50_000):
        for row in rows:
            place = dict(zip(cols, row))
            place["lat"] = round(place["lat"], 6)
            place["lng"] = round(place["lng"], 6)
            cells[geohash(place["lat"], place["lng"])].append(place)

    release_dir = out / "tiles" / release
    release_dir.mkdir(parents=True, exist_ok=True)
    for gh5, places in cells.items():
        (release_dir / f"{gh5}.json").write_text(json.dumps(places, separators=(",", ":")))
    (release_dir / "index.json").write_text(json.dumps(sorted(cells)))
    (out / "tiles" / "latest.json").write_text(json.dumps({"release": release}))
    print(f"{release}: {sum(len(p) for p in cells.values())} places in {len(cells)} cells -> {release_dir}")
    return len(cells)


def upload(out: Path, release: str, bucket: str) -> None:
    subprocess.run(
        ["aws", "s3", "sync", "--only-show-errors", "--content-type", "application/json",
         str(out / "tiles" / release), f"s3://{bucket}/tiles/{release}"],
        check=True,
    )
    subprocess.run(
        ["aws", "s3", "cp", "--only-show-errors", "--content-type", "application/json",
         "--cache-control", "no-cache", str(out / "tiles" / "latest.json"), f"s3://{bucket}/tiles/latest.json"],
        check=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--bucket", default=os.environ.get("TILES_BUCKET"), help="upload here; omit for a local dry run")
    parser.add_argument("--out", type=Path, help="local output dir (default: a temp dir)")
    parser.add_argument("--release", help="Overture release (default: newest)")
    parser.add_argument("--bbox", type=float, nargs=4, metavar=("XMIN", "YMIN", "XMAX", "YMAX"),
                        default=CONTIGUOUS_US)
    args = parser.parse_args()

    release = args.release or newest_release()
    out = args.out or Path(tempfile.mkdtemp(prefix="tiles-"))
    if build(release, tuple(args.bbox), out) == 0:
        raise SystemExit("no places found; refusing to publish an empty release")
    if args.bucket:
        upload(out, release, args.bucket)
        print(f"uploaded to s3://{args.bucket}/tiles/{release}")


if __name__ == "__main__":
    main()

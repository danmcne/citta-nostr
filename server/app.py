"""Città Nostr web server.

Serves the static frontend, the city-profile registry, and (if the indexer
has populated the database) a queryable events API.

Run:
    uvicorn server.app:app --reload --port 8400
"""
from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .indexer import DB_PATH

ROOT = Path(__file__).resolve().parent.parent
CITIES_DIR = ROOT / "config" / "cities"
STATIC_DIR = ROOT / "static"

app = FastAPI(title="Città Nostr", version="0.8.0")
LIVE_CITY = os.environ.get("CITTANOSTR_CITY")
if not LIVE_CITY:
    from coincurve import PrivateKey
    from tools import seed_events


# ------------------------------------------------------------------ config

def is_city_profile(path: Path) -> bool:
    """Demo datasets share the configuration directory with city profiles."""
    return (not path.name.endswith(".demo.json") and path.is_file()
            and path.resolve().parent == CITIES_DIR.resolve())


@app.get("/api/cities")
def list_cities() -> list[dict]:
    out = []
    for path in sorted(CITIES_DIR.glob("*.json")):
        if not is_city_profile(path):
            continue
        c = json.loads(path.read_text())
        out.append({"id": c["id"], "name": c["name"],
                    "displayName": c["branding"]["displayName"]})
    return out


@app.get("/api/cities/{city_id}")
def get_city(city_id: str) -> dict:
    path = CITIES_DIR / f"{city_id}.json"
    if not is_city_profile(path):
        raise HTTPException(404, "unknown city")
    return json.loads(path.read_text())


@app.get("/api/home")
def home(response: Response) -> dict:
    """The default install opens a private, freshly dated Bari demonstration."""
    response.headers["Cache-Control"] = "no-store"
    if LIVE_CITY:
        return get_city(LIVE_CITY)

    city = get_city("bari")
    city["relays"] = []
    testnet = os.environ.get("CITTANOSTR_TESTNET_MINT")
    if testnet:
        url = urlsplit(testnet)
        if url.scheme != "https" or not url.hostname or url.username or url.query or url.fragment:
            raise HTTPException(503, "CITTANOSTR_TESTNET_MINT needs an HTTPS mint URL")
        city.update(mints=[testnet], lightningNetwork="testnet")
    else:
        city.update(mints=["https://practice-mint.invalid"], lightningNetwork="practice")
    path = CITIES_DIR / "bari.demo.json"
    try:
        dataset = json.loads(path.read_text())
        events, publishers, places = seed_events.build_batch(
            city, dataset, lambda _: PrivateKey())
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(503, f"Check config/cities/{path.name}: "
                                 f"{getattr(exc, 'strerror', None) or exc}") from exc
    city.update(trustedPublishers=publishers, trustedPlaces=places,
                demoEvents=events)
    return city


# ------------------------------------------------------------------ events
# Served from the indexer's SQLite. The web client currently talks to relays
# directly; this endpoint is the foundation for server-side search later.

@app.get("/api/events")
def list_events(
    city: str = "bari",
    start_after: int | None = Query(None, description="unix seconds"),
    start_before: int | None = Query(None, description="unix seconds"),
    a11y: str | None = Query(None, description="comma-separated, ALL must match"),
) -> list[dict]:
    if not DB_PATH.exists():
        return []
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    sql = "SELECT * FROM events WHERE city = ?"
    args: list = [city]
    if start_after is not None:
        sql += " AND start >= ?"
        args.append(start_after)
    if start_before is not None:
        sql += " AND start <= ?"
        args.append(start_before)
    sql += " ORDER BY start ASC LIMIT 500"
    rows = [dict(r) for r in db.execute(sql, args)]
    for r in rows:
        r["a11y"] = json.loads(r["a11y"])
        r["tags"] = json.loads(r["tags"])
        r.pop("raw", None)
    if a11y:
        need = {v.strip() for v in a11y.split(",") if v.strip()}
        rows = [r for r in rows if need <= set(r["a11y"])]
    return rows


# ------------------------------------------------------------------ static

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")

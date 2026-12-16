from __future__ import annotations

import http.client
import json
import math
import threading
import time
import urllib.request
from collections import deque
from collections.abc import Callable, Mapping
from pathlib import Path
from urllib.parse import urlencode, urlsplit

HOST = "api.open-meteo.com"
ENDPOINT = f"https://{HOST}/v1/forecast"
PROVIDER = "Open-Meteo"
USER_AGENT = "local-map-simulator/1.0"
TIMEOUT = 4.0
MAX_BYTES = 64 * 1024
FRESH = 600.0
STALE = 3600.0
HOURLY_LIMIT = 60
RAIN_MAX = 300.0
SNOW_MAX = 30.0
CURRENT = ("temperature_2m", "relative_humidity_2m", "rain", "showers", "snowfall", "weather_code", "cloud_cover",
           "visibility", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m")
WMO = frozenset((0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99))
THUNDER = frozenset((95, 96, 99))
FREEZING = frozenset((56, 57, 66, 67))
PREFIX = "place="
NONE = {"source": "none", "provider": None, "observed": None, "fetched": None, "reading": None}

Place = tuple[float, float]
Fetcher = Callable[[str], bytes]


def request_url(lat: float, lon: float) -> str:
    query = urlencode({"latitude": f"{lat:.2f}", "longitude": f"{lon:.2f}", "current": ",".join(CURRENT),
                       "wind_speed_unit": "ms", "timeformat": "unixtime", "timezone": "GMT"}, safe=",")
    return f"{ENDPOINT}?{query}"


def outgoing(url: str) -> urllib.request.Request:
    parts = urlsplit(url)
    if (parts.scheme, parts.netloc, parts.path) != ("https", HOST, "/v1/forecast"):
        raise ValueError("weather requests go only to the fixed forecast endpoint")
    return urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}, method="GET")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: urllib.request.Request, fp: object, code: int, msg: str, headers: object,
                         newurl: str) -> None:
        return None


def opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)


def open_meteo(url: str, through: urllib.request.OpenerDirector | None = None) -> bytes:
    request = outgoing(url)
    with (through or opener()).open(request, timeout=TIMEOUT) as response:
        if response.status != 200:
            raise ValueError("weather answer was not 200")
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ValueError("weather answer too large")
    return body


def number(value: object, low: float, high: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        return None
    return float(value)


def refuse_constant(name: str) -> None:
    raise ValueError(f"{name} is not a number")


def decode(raw: bytes) -> dict[str, object] | None:
    try:
        data = json.loads(raw, parse_constant=refuse_constant)
    except (ValueError, RecursionError):
        return None
    current = data.get("current") if isinstance(data, dict) else None
    return current if isinstance(current, dict) else None


def optional(current: dict[str, object], key: str, low: float, high: float) -> tuple[bool, float | None]:
    value = current.get(key)
    if value is None:
        return True, None
    found = number(value, low, high)
    return found is not None, found


def parse(raw: bytes, now: float) -> dict[str, object] | None:
    current = decode(raw)
    if current is None:
        return None
    interval = number(current.get("interval"), 60, 3600)
    observed = number(current.get("time"), now - 3 * 3600, now + 3600)
    fields = {"temperature": number(current.get("temperature_2m"), -90, 60),
              "humidity": number(current.get("relative_humidity_2m"), 0, 100),
              "rain": number(current.get("rain"), 0, RAIN_MAX), "showers": number(current.get("showers"), 0, RAIN_MAX),
              "snowfall": number(current.get("snowfall"), 0, SNOW_MAX), "code": number(current.get("weather_code"), 0, 99),
              "cloud": number(current.get("cloud_cover"), 0, 100), "speed": number(current.get("wind_speed_10m"), 0, 120),
              "gust": number(current.get("wind_gusts_10m"), 0, 120), "from": number(current.get("wind_direction_10m"), 0, 360)}
    seen, visibility = optional(current, "visibility", 0, 100000)
    if interval is None or observed is None or not seen or any(v is None for v in fields.values()):
        return None
    code = fields["code"]
    if not code.is_integer() or int(code) not in WMO:
        return None
    per_hour = 3600 / interval
    rain, snow = (fields["rain"] + fields["showers"]) * per_hour, fields["snowfall"] * per_hour
    if rain > RAIN_MAX or snow > SNOW_MAX:
        return None
    temperature = fields["temperature"]
    reading = {"temperature": temperature, "humidity": fields["humidity"] / 100, "windSpeed": fields["speed"],
               "windGust": max(fields["gust"], fields["speed"]), "windFrom": fields["from"], "rain": rain, "snow": snow,
               "cloud": fields["cloud"] / 100, "visibility": visibility, "code": int(code), "thunder": int(code) in THUNDER,
               "freezing": int(code) in FREEZING or temperature <= 0}
    return {"observed": int(observed) * 1000, "reading": reading}


def centre(value: object) -> Place | None:
    if not isinstance(value, list) or len(value) != 2:
        return None
    lat, lon = number(value[0], -90, 90), number(value[1], -180, 180)
    return None if lat is None or lon is None else (lat, lon)


def city_table(index: Path) -> dict[str, Place]:
    try:
        data = json.loads(index.read_bytes())
    except (OSError, ValueError):
        return {}
    cities = data.get("cities") if isinstance(data, dict) else None
    table: dict[str, Place] = {}
    for city in cities if isinstance(cities, list) else []:
        place = centre(city.get("center")) if isinstance(city, dict) else None
        if place is None:
            continue
        pieces = city.get("pieces") if isinstance(city.get("pieces"), list) else []
        for slug in [city.get("slug"), *(p.get("slug") for p in pieces if isinstance(p, dict))]:
            if isinstance(slug, str):
                table[slug] = place
    return table


class WeatherFeed:
    def __init__(self, places: Mapping[str, Place], fetch: Fetcher, clock: Callable[[], float] = time.time) -> None:
        self.places, self.fetch, self.clock = dict(places), fetch, clock
        self.lock = threading.Lock()
        self.good: dict[str, dict[str, object]] = {}
        self.tried: dict[str, float] = {}
        self.calls: deque[float] = deque()

    def claim(self, slug: str, now: float) -> bool:
        with self.lock:
            while self.calls and now - self.calls[0] >= 3600:
                self.calls.popleft()
            if now - self.tried.get(slug, -math.inf) < FRESH or len(self.calls) >= HOURLY_LIMIT:
                return False
            self.tried[slug] = now
            self.calls.append(now)
            return True

    def pull(self, place: Place, now: float) -> dict[str, object] | None:
        try:
            raw = self.fetch(request_url(*place))
        except (OSError, ValueError, http.client.HTTPException):
            return None
        return parse(raw, now)

    def answer(self, slug: str) -> dict[str, object]:
        place = self.places.get(slug)
        if place is None:
            return dict(NONE)
        now = self.clock()
        if self.claim(slug, now) and (found := self.pull(place, now)) is not None:
            with self.lock:
                self.good[slug] = {**found, "fetched": now}
        with self.lock:
            good = self.good.get(slug)
        if good is None or now - good["fetched"] > STALE:
            return dict(NONE)
        source = "live" if now - good["fetched"] < FRESH else "stale"
        return {"source": source, "provider": PROVIDER, "observed": good["observed"], "fetched": good["fetched"] * 1000,
                "reading": dict(good["reading"])}


def respond(feed: WeatherFeed | None, query: str) -> bytes | None:
    if not query.startswith(PREFIX):
        return None
    slug = query[len(PREFIX):]
    if feed is not None and slug not in feed.places:
        return None
    answer = dict(NONE) if feed is None else feed.answer(slug)
    return json.dumps(answer, separators=(",", ":"), allow_nan=False).encode()

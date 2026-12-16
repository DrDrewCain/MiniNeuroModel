from __future__ import annotations

import http.client
import json
import re
import socket
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from scripts import weather_feed as feed

ROOT = Path(__file__).resolve().parents[2]
NOW = 1_797_000_000.0
CHICAGO = (41.8786, -87.6251)


@pytest.fixture(autouse=True)
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise AssertionError("a weather test tried to reach the network")
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)


def payload(**current: object) -> bytes:
    base: dict[str, object] = {
        "time": int(NOW) - 300, "interval": 900, "temperature_2m": -3.4, "relative_humidity_2m": 81,
        "rain": 0.2, "showers": 0.1, "snowfall": 0.05, "weather_code": 71, "cloud_cover": 96,
        "visibility": 2400.0, "wind_speed_10m": 6.2, "wind_direction_10m": 250, "wind_gusts_10m": 11.8,
    }
    base.update(current)
    return json.dumps({"latitude": 41.875, "longitude": -87.625, "timezone": "GMT", "current_units": {"time": "unixtime"},
                       "current": {k: v for k, v in base.items() if v is not ...}}).encode()


def test_request_goes_to_one_fixed_host_with_rounded_coordinates_and_nothing_else() -> None:
    url = feed.request_url(*CHICAGO)
    parts = urlsplit(url)
    assert (parts.scheme, parts.netloc, parts.path) == ("https", "api.open-meteo.com", "/v1/forecast")
    query = parse_qs(parts.query, strict_parsing=True)
    assert set(query) == {"latitude", "longitude", "current", "wind_speed_unit", "timeformat", "timezone"}
    assert query["latitude"] == ["41.88"] and query["longitude"] == ["-87.63"]
    assert query["current"] == ["temperature_2m,relative_humidity_2m,rain,showers,snowfall,weather_code,cloud_cover,"
                                "visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m"]
    assert (query["wind_speed_unit"], query["timeformat"], query["timezone"]) == (["ms"], ["unixtime"], ["GMT"])
    assert feed.request_url(50.4501, 30.5234).startswith("https://api.open-meteo.com/v1/forecast?latitude=50.45&longitude=30.52&")


def test_outgoing_request_names_only_the_generic_client() -> None:
    request = feed.outgoing(feed.request_url(*CHICAGO))
    assert dict(request.header_items()) == {"User-agent": "local-map-simulator/1.0", "Accept": "application/json"}
    assert request.get_method() == "GET" and request.data is None
    with pytest.raises(ValueError):
        feed.outgoing("https://example.com/v1/forecast?latitude=1&longitude=2")
    with pytest.raises(ValueError):
        feed.outgoing("http://api.open-meteo.com/v1/forecast?latitude=1&longitude=2")
    with pytest.raises(ValueError):
        feed.outgoing("https://api.open-meteo.com.evil.example/v1/forecast?latitude=1")


def test_opener_uses_no_proxy_no_cookies_and_refuses_redirects(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("https_proxy", "http://proxy.example:8080")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example:8080")
    opener = feed.opener()
    kinds = {type(h) for h in opener.handlers}
    assert not any(issubclass(k, urllib.request.HTTPCookieProcessor) for k in kinds)
    assert not any(getattr(h, "proxies", {}) for h in opener.handlers), "an environment proxy would see the request"
    assert not any(hasattr(h, "https_open") and isinstance(h, urllib.request.ProxyHandler) for h in opener.handlers)
    redirects = [h for h in opener.handlers if isinstance(h, urllib.request.HTTPRedirectHandler)]
    assert redirects and all(isinstance(h, feed.NoRedirect) for h in redirects)
    request = feed.outgoing(feed.request_url(*CHICAGO))
    assert redirects[0].redirect_request(request, None, 302, "Found", {}, "https://elsewhere.example/") is None


class Response:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self.body, self.status, self.asked = body, status, []

    def __enter__(self) -> Response:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self, size: int) -> bytes:
        self.asked.append(size)
        return self.body[:size]


class Opener:
    def __init__(self, response: Response) -> None:
        self.response, self.calls = response, []

    def open(self, request: urllib.request.Request, timeout: float) -> Response:
        self.calls.append((request.full_url, timeout))
        return self.response


def test_fetch_waits_four_seconds_and_reads_at_most_64_kilobytes() -> None:
    url = feed.request_url(*CHICAGO)
    small = Opener(Response(payload()))
    assert feed.open_meteo(url, small) == payload()
    assert small.calls == [(url, 4.0)] and small.response.asked == [65537]
    with pytest.raises(ValueError):
        feed.open_meteo(url, Opener(Response(b" " * 65537)))
    assert len(feed.open_meteo(url, Opener(Response(b" " * 65536)))) == 65536
    with pytest.raises(ValueError):
        feed.open_meteo(url, Opener(Response(payload(), status=203)))
    with pytest.raises(ValueError):
        feed.open_meteo("https://example.com/v1/forecast?x=1", small)


def test_a_good_answer_becomes_si_values_with_rates_per_hour() -> None:
    parsed = feed.parse(payload(), NOW)
    assert parsed is not None
    assert parsed["observed"] == (int(NOW) - 300) * 1000
    reading = parsed["reading"]
    assert reading == {"temperature": -3.4, "humidity": 0.81, "windSpeed": 6.2, "windGust": 11.8, "windFrom": 250.0,
                       "rain": pytest.approx(1.2), "snow": pytest.approx(0.2), "cloud": 0.96, "visibility": 2400.0,
                       "code": 71, "thunder": False, "freezing": True}
    assert list(reading) == ["temperature", "humidity", "windSpeed", "windGust", "windFrom", "rain", "snow", "cloud",
                             "visibility", "code", "thunder", "freezing"]
    hourly = feed.parse(payload(interval=3600, rain=1.5, showers=0.5, snowfall=0), NOW)
    assert hourly is not None and hourly["reading"]["rain"] == pytest.approx(2.0) and hourly["reading"]["snow"] == 0


def test_thunder_freezing_gust_and_missing_visibility_are_built_here() -> None:
    storm = feed.parse(payload(weather_code=95, temperature_2m=18.0), NOW)
    assert storm is not None and storm["reading"]["thunder"] is True and storm["reading"]["freezing"] is False
    for code in (96, 99):
        assert feed.parse(payload(weather_code=code, temperature_2m=18.0), NOW)["reading"]["thunder"] is True
    for code in (56, 57, 66, 67):
        assert feed.parse(payload(weather_code=code, temperature_2m=1.5), NOW)["reading"]["freezing"] is True
    assert feed.parse(payload(weather_code=61, temperature_2m=0.0), NOW)["reading"]["freezing"] is True
    assert feed.parse(payload(weather_code=61, temperature_2m=0.1), NOW)["reading"]["freezing"] is False
    lull = feed.parse(payload(wind_speed_10m=7.0, wind_gusts_10m=5.0), NOW)
    assert lull is not None and lull["reading"]["windGust"] == 7.0
    for gone in (..., None):
        blind = feed.parse(payload(visibility=gone), NOW)
        assert blind is not None and blind["reading"]["visibility"] is None


@pytest.mark.parametrize("field,value", [
    ("temperature_2m", -90.5), ("temperature_2m", 60.5), ("temperature_2m", "12"), ("temperature_2m", True),
    ("temperature_2m", None), ("temperature_2m", ...), ("temperature_2m", [1]),
    ("relative_humidity_2m", -1), ("relative_humidity_2m", 100.5),
    ("wind_speed_10m", -0.1), ("wind_speed_10m", 120.5), ("wind_gusts_10m", 121), ("wind_gusts_10m", False),
    ("wind_direction_10m", -1), ("wind_direction_10m", 360.5),
    ("rain", -0.1), ("showers", -0.1), ("snowfall", -0.01), ("rain", 80), ("snowfall", 8),
    ("cloud_cover", -1), ("cloud_cover", 100.5), ("visibility", -1), ("visibility", 100001), ("visibility", "far"),
    ("weather_code", 4), ("weather_code", 50), ("weather_code", 100), ("weather_code", 61.5), ("weather_code", True),
    ("interval", 0), ("interval", -900), ("interval", 7200), ("interval", "900"),
    ("time", NOW + 7200), ("time", NOW - 4 * 3600), ("time", "2026-12-15T18:45"),
])
def test_anything_outside_sane_ranges_means_no_reading(field: str, value: object) -> None:
    assert feed.parse(payload(**{field: value}), NOW) is None


@pytest.mark.parametrize("raw", [
    b"", b"not json", b"[]", b'{"current": []}', b'{"current": null}', b'{"latitude": 41.9}',
    b'{"current": {"temperature_2m": NaN}}', payload().replace(b"-3.4", b"NaN"), payload().replace(b"-3.4", b"Infinity"),
    payload().replace(b"-3.4", b"-Infinity"), payload().replace(b"-3.4", b"1e999"), payload().replace(b"41.875", b"NaN"),
    b"[" * 100000 + b"]" * 100000, "ÿ".encode("latin-1"),
])
def test_malformed_answers_mean_no_reading(raw: bytes) -> None:
    assert feed.parse(raw, NOW) is None


def test_no_string_from_outside_reaches_the_page() -> None:
    hostile = json.loads(payload())
    hostile["timezone"] = "<script>alert(1)</script>"
    hostile["current"]["note"] = "<img src=x onerror=alert(1)>"
    hostile["current_units"] = {"temperature_2m": "<b>"}
    places = {"chicago-downtown": CHICAGO}
    answer = feed.WeatherFeed(places, lambda _url: json.dumps(hostile).encode(), lambda: NOW).answer("chicago-downtown")
    text = json.dumps(answer)
    assert "<" not in text and "alert" not in text
    strings = []

    def walk(value: object) -> None:
        if isinstance(value, str):
            strings.append(value)
        elif isinstance(value, dict):
            for key, item in value.items():
                walk(key)
                walk(item)

    walk(answer)
    keys = {"source", "provider", "observed", "fetched", "reading", "temperature", "humidity", "windSpeed", "windGust",
            "windFrom", "rain", "snow", "cloud", "visibility", "code", "thunder", "freezing"}
    assert set(strings) <= keys | {"live", "Open-Meteo"}


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> float:
        return self.now


class Fetcher:
    def __init__(self, answers: list[object]) -> None:
        self.answers, self.urls = answers, []

    def __call__(self, url: str) -> bytes:
        self.urls.append(url)
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, BaseException):
            raise answer
        assert isinstance(answer, bytes)
        return answer


def made(answers: list[object], places: dict[str, tuple[float, float]] | None = None) -> tuple[feed.WeatherFeed, Fetcher, Clock]:
    fetcher, clock = Fetcher(answers), Clock()
    return feed.WeatherFeed(places or {"chicago-downtown": CHICAGO, "kyiv": (50.45, 30.52)}, fetcher, clock), fetcher, clock


def test_a_place_is_asked_at_most_once_per_ten_minutes_and_served_from_cache() -> None:
    weather, fetcher, clock = made([payload()])
    first = weather.answer("chicago-downtown")
    assert first["source"] == "live" and first["provider"] == "Open-Meteo" and first["fetched"] == NOW * 1000
    assert first["reading"]["windFrom"] == 250.0 and len(fetcher.urls) == 1
    clock.now += 599
    assert weather.answer("chicago-downtown") == first and len(fetcher.urls) == 1
    clock.now = NOW + 600
    assert weather.answer("chicago-downtown")["fetched"] == (NOW + 600) * 1000 and len(fetcher.urls) == 2
    assert fetcher.urls[0] == feed.request_url(*CHICAGO)


def test_a_failed_fetch_serves_the_last_reading_as_stale_for_an_hour_then_none() -> None:
    weather, fetcher, clock = made([payload(), OSError("down"), OSError("down")])
    good = weather.answer("chicago-downtown")
    clock.now = NOW + 600
    stale = weather.answer("chicago-downtown")
    assert stale["source"] == "stale" and stale["reading"] == good["reading"] and stale["fetched"] == good["fetched"]
    clock.now = NOW + 900
    assert weather.answer("chicago-downtown")["source"] == "stale" and len(fetcher.urls) == 2
    clock.now = NOW + 3600
    assert weather.answer("chicago-downtown")["source"] == "stale"
    clock.now = NOW + 3601
    assert weather.answer("chicago-downtown") == {"source": "none", "provider": None, "observed": None, "fetched": None, "reading": None}


@pytest.mark.parametrize("failure", [
    OSError("refused"), socket.timeout("slow"), ValueError("too big"), http.client.IncompleteRead(b""),
    urllib.error.HTTPError("https://api.open-meteo.com/", 302, "Found", None, None), b"<html>", payload(rain=-1),
])
def test_every_kind_of_failure_is_no_reading_and_still_counts_as_the_one_request(failure: object) -> None:
    weather, fetcher, clock = made([failure])
    assert weather.answer("chicago-downtown")["source"] == "none"
    clock.now += 300
    assert weather.answer("chicago-downtown")["source"] == "none" and len(fetcher.urls) == 1


def test_no_more_than_sixty_requests_an_hour_in_all() -> None:
    places = {f"city-{k}": (float(k % 80), float(k)) for k in range(70)}
    weather, fetcher, clock = made([payload()], places)
    sources = [weather.answer(f"city-{k}")["source"] for k in range(70)]
    assert sources.count("live") == 60 and sources[60:] == ["none"] * 10 and len(fetcher.urls) == 60
    clock.now = NOW + 1800
    assert weather.answer("city-65")["source"] == "none" and len(fetcher.urls) == 60
    clock.now = NOW + 3600
    assert weather.answer("city-65")["source"] == "live" and len(fetcher.urls) == 61


def test_unknown_places_and_a_switched_off_feed_never_call_out() -> None:
    weather, fetcher, _ = made([payload()])
    for name in ("atlantis", "", "chicago"):
        assert weather.answer(name)["source"] == "none"
    assert fetcher.urls == []
    assert json.loads(feed.respond(None, "place=chicago-downtown")) == {"source": "none", "provider": None, "observed": None, "fetched": None, "reading": None}


@pytest.mark.parametrize("query", [
    "", "place=", "place=Chicago", "place=../kyiv", "place=kyiv&latitude=1", "latitude=41&longitude=-87",
    "place=kyiv&host=example.com", "place=https://example.com", "place=" + "a" * 49, "place=kyiv%00", "place=kyiv;x",
])
def test_the_page_may_name_only_a_place_slug(query: str) -> None:
    weather, fetcher, _ = made([payload()])
    assert feed.respond(weather, query) is None
    assert fetcher.urls == []


def test_the_page_gets_the_feed_answer_for_a_slug() -> None:
    weather, fetcher, _ = made([payload()])
    body = feed.respond(weather, "place=kyiv")
    assert body is not None and json.loads(body)["source"] == "live"
    assert fetcher.urls == [feed.request_url(50.45, 30.52)]


def test_places_come_from_the_mapped_city_index() -> None:
    table = feed.city_table(ROOT / "assets" / "cities" / "index.json")
    index = json.loads((ROOT / "assets" / "cities" / "index.json").read_text())
    centres = {c["slug"]: tuple(c["center"]) for c in index["cities"]}
    assert len(centres) == 36
    assert set(table) == set(centres) | {"barcelona-piece-1", "london-piece-1", "new-york-piece-1", "paris-piece-1"}
    for slug in ("chicago-downtown", "kyiv", "tokyo", "sao-paulo"):
        assert table[slug] == centres[slug]
    assert table["barcelona-piece-1"] == centres["barcelona"]
    for slug in ("synevyr", "atlantis", "cities", "chicago"):
        assert slug not in table
    assert feed.city_table(ROOT / "missing.json") == {}


def test_the_place_from_the_request_is_only_a_key_into_the_server_table() -> None:
    source = (ROOT / "scripts" / "weather_feed.py").read_text()
    assert "import re" not in source and "re.compile" not in source
    weather, fetcher, _ = made([payload()])
    for query in ("place=kyiv", "place=chicago-downtown"):
        assert feed.respond(weather, query) is not None
    assert fetcher.urls == [feed.request_url(50.45, 30.52), feed.request_url(*CHICAGO)]


def test_the_server_hook_is_one_route_and_one_switch() -> None:
    server = (ROOT / "scripts" / "world_lab.py").read_text()
    assert re.search(r'elif parts\.path == "/weather\.json":\n\s+body = respond\(lab\.weather, parts\.query\)', server)
    assert '"--no-live-weather"' in server
    assert re.search(r"weather=None if args\.no_live_weather else WeatherFeed\(city_table\(CITIES / \"index\.json\"\), open_meteo\)", server)
    from scripts import world_lab
    assert world_lab.Lab.__init__.__defaults__[-1] is None

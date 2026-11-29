#!/usr/bin/env python3
"""Bounded social-surface surveyor.

This is the practical daily-lane wrapper for Instagram/Facebook-style surfaces:

1. pick known source routes from Supabase;
2. probe each profile sequentially with the persisted auth profile;
3. record a surface disposition;
4. optionally ingest one MTG-looking media artifact as evidence.
5. promote clear social event artifacts through the canonical event promoter;
6. promote unambiguous official hours changes and create explicit review
   proposals when the hours are extractable but still ambiguous.

It intentionally does not create proposals, exports, run notes, or ledger edits.
It does not fabricate Events from fuzzy social media text. A social source must
show concrete date + time + MTG event facts before it enters the canonical event
promoter. Vague profile/chrome text is retained only as surface/artifact state.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from supabase_typed_rpc import psql_rows_or_raise, resolve_database_url, run_psql, sql_literal

PACIFIC = ZoneInfo("America/Los_Angeles")
READABLE_SOCIAL_STATUSES = {"candidate_posts_visible", "candidate_media_visible"}


def survey_day() -> date:
    return datetime.now(PACIFIC).date()


ROOT = Path(__file__).resolve().parents[1]
BLESSED_PYTHON = ROOT / ".venv" / "Scripts" / "python.exe"
PROBE_SCRIPT = ROOT / "scripts" / "social_surface_probe.mjs"
SURFACE_SCRIPT = ROOT / "scripts" / "record_surface_check.py"
ARTIFACT_SCRIPT = ROOT / "scripts" / "ingest_social_probe_artifact.py"
EVENT_SCRIPT = ROOT / "scripts" / "record_official_event.py"

MTG_TERMS = {
    "magic",
    "mtg",
    "commander",
    "edh",
    "draft",
    "sealed",
    "prerelease",
    "standard",
    "modern",
    "pauper",
    "fnm",
    "hobbit",
    "avatar",
    "strixhaven",
}
NON_MTG_GAME_TERMS = {
    "lorcana",
    "disney",
    "pokemon",
    "one piece",
    "yugioh",
    "riftbound",
    "gundam",
}
EVENTISH_TERMS = {
    "today",
    "tomorrow",
    "tournament",
    "event",
    "sign up",
    "signup",
    "capacity",
    "players",
    "winner",
    "winners",
    "entry",
    "free",
    "$",
}
STRONG_EVENT_TERMS = {
    "commander",
    "draft",
    "sealed",
    "prerelease",
    "standard",
    "modern",
    "pauper",
    "fnm",
    "tournament",
    "event",
    "entry",
    "players",
    "capacity",
}
URGENT_OPERATIONAL_TERMS = {
    "closed",
    "closure",
    "cancel",
    "cancelled",
    "canceled",
    "postponed",
    "delayed",
    "no events",
    "hours",
    "holiday hours",
    "tomorrow's hours",
}
PROMO_SIGNAL_TERMS = {
    "raffle",
    "giveaway",
    "promo",
    "promotion",
    "prize",
    "free",
    "commander party",
}
MONTHS = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}
DATE_WORD_RE = re.compile(
    r"\b(today|tomorrow|tonight|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b",
    re.IGNORECASE,
)
WEEKDAYS = {
    "mon": 0,
    "monday": 0,
    "tue": 1,
    "tues": 1,
    "tuesday": 1,
    "wed": 2,
    "wednesday": 2,
    "thu": 3,
    "thur": 3,
    "thurs": 3,
    "thursday": 3,
    "fri": 4,
    "friday": 4,
    "sat": 5,
    "saturday": 5,
    "sun": 6,
    "sunday": 6,
}
MONTH_DAY_RE = re.compile(
    r"\b("
    + "|".join(sorted(MONTHS, key=len, reverse=True))
    + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b",
    re.IGNORECASE,
)
SLASH_DATE_RE = re.compile(r"\b(\d{1,2})/(\d{1,2})(?:/(20\d{2}|\d{2}))?\b")
TIME_RE = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", re.IGNORECASE)
TIME_TOKEN_RE = re.compile(r"\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b", re.IGNORECASE)
TIME_RANGE_RE = re.compile(
    r"(?P<open>\d{1,2}(?::\d{2})?\s*(?:am|pm))\s*(?:-|–|—|to)\s*"
    r"(?P<close>\d{1,2}(?::\d{2})?\s*(?:am|pm))",
    re.IGNORECASE,
)
HOURS_DAY_KEYS = {
    "sunday": "0",
    "monday": "1",
    "tuesday": "2",
    "wednesday": "3",
    "thursday": "4",
    "friday": "5",
    "saturday": "6",
}


@dataclass(frozen=True)
class SocialSource:
    venue_id: str
    venue_name: str
    source_id: str
    url: str
    venue_count: int = 1


def normalize_social_profile_url(platform: str, url: str) -> str:
    """Return a profile URL when the stored route is a common post/reel URL."""

    parsed = urlparse(url)
    parts = [part for part in parsed.path.split("/") if part]
    if not parts:
        return url
    if platform == "facebook":
        if parts[0] in {"posts", "photos", "videos", "reel", "reels", "events"}:
            return url
        if len(parts) >= 2 and parts[1] in {"posts", "photos", "videos", "reels", "events"}:
            return f"https://www.facebook.com/{parts[0]}"
        return url
    if parts[0] in {"p", "reel", "tv", "stories"}:
        return url
    username = parts[0]
    return f"https://www.instagram.com/{username}/"


def blessed_python() -> str:
    return str(BLESSED_PYTHON if BLESSED_PYTHON.exists() else Path(sys.executable))


def run_command(command: list[str], *, timeout: int = 120) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=ROOT,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )


def query_sources(
    database_url: str,
    *,
    platform: str,
    limit: int,
    include_ids: list[str],
    include_suppressed: bool,
) -> list[SocialSource]:
    id_filter = ""
    if include_ids:
        quoted = ",".join("'" + value.replace("'", "''") + "'" for value in include_ids)
        id_filter = f"and v.id in ({quoted})"
    eligibility_filter = ""
    if not include_suppressed:
        eligibility_filter = """
  and (
    ess.entity_id is null
    or (
      ess.terminal_outcome is null
      and (
        ess.next_eligible_check_at is null
        or ess.next_eligible_check_at <= now()
      )
    )
  )
"""
    sql = f"""
with per_venue as (
select distinct on (v.id)
  v.id as venue_id,
  v.name as venue_name,
  s.id as source_id,
  s.url,
  greatest(ess.checked_at, s.last_checked::timestamptz) as last_checked_at,
  (
    select count(distinct linked.entity_id)
    from public.entity_sources linked
    where linked.source_id = s.id
      and linked.entity_type = 'venue'
  ) as venue_count
from public.sources s
join public.entity_sources es on es.source_id = s.id
join public.venues v on v.id = es.entity_id and es.entity_type = 'venue'
left join public.entity_surface_selection_state ess
  on ess.entity_type = 'venue'
  and ess.entity_id = v.id
  and ess.surface_type = '{platform}'
where lower(coalesce(s.url,'')) like '%instagram%'
  and coalesce(s.url,'') <> ''
  and s.id not like 'src-social-post-%'
  {eligibility_filter}
  {id_filter}
order by v.id, s.last_checked asc nulls first, s.id
)
select venue_id, venue_name, source_id, url, venue_count
from per_venue
order by last_checked_at asc nulls first, venue_id
limit {int(limit)};
"""
    if platform == "facebook":
        sql = sql.replace("%instagram%", "%facebook%")
    rows = psql_rows_or_raise(run_psql(sql, database_url))
    return [
        SocialSource(
            venue_id=row["venue_id"],
            venue_name=row["venue_name"],
            source_id=row["source_id"],
            url=row["url"],
            venue_count=int(row.get("venue_count") or 1),
        )
        for row in rows
    ]


def load_probe_path_from_output(output: str) -> Path | None:
    try:
        payload = json.loads(output)
    except json.JSONDecodeError:
        start = output.find("{")
        end = output.rfind("}")
        if start < 0 or end <= start:
            return None
        payload = json.loads(output[start : end + 1])
    path = payload.get("outputPath")
    return Path(path) if path else None


def probe_source(source: SocialSource, *, platform: str, max_links: int, max_scrolls: int) -> tuple[Path | None, dict[str, Any] | None, str | None]:
    command = [
        "node",
        str(PROBE_SCRIPT),
        "--platform",
        platform,
        "--url",
        normalize_social_profile_url(platform, source.url),
        "--max-links",
        str(max_links),
        "--max-scrolls",
        str(max_scrolls),
    ]
    result = run_command(command, timeout=150)
    output = "\n".join(part for part in (result.stdout, result.stderr) if part).strip()
    if result.returncode != 0:
        return None, None, output[:500]
    probe_path = load_probe_path_from_output(output)
    if not probe_path or not probe_path.exists():
        return None, None, "probe completed but did not produce a readable outputPath"
    return probe_path, json.loads(probe_path.read_text(encoding="utf-8")), None


def candidate_text(candidate: dict[str, Any]) -> str:
    return " ".join(
        str(candidate.get(key) or "") for key in ("alt", "nearbyText", "text")
    ).lower()


def candidate_text_raw(candidate: dict[str, Any]) -> str:
    alt = str(candidate.get("alt") or "")
    # Generated Instagram alt text can begin with the upload date, not
    # the date printed on the flyer. Do not pass that prefix to event parsing.
    boilerplate = re.match(r"^(?:photo|video) by [^.\n]{1,180}? on ", alt, re.I)
    if boilerplate:
        posted = MONTH_DAY_RE.match(alt, boilerplate.end())
        if posted and posted.group(3):
            alt = alt[posted.end():].lstrip(" .:\u2013-")
    return " ".join([alt, str(candidate.get("nearbyText") or ""), str(candidate.get("text") or "")]).strip()


def parse_time_value(text: str) -> str | None:
    match = TIME_RE.search(text)
    if not match:
        return None
    hour = int(match.group(1))
    minute = int(match.group(2) or "0")
    if not 1 <= hour <= 12 or not 0 <= minute <= 59:
        return None
    meridiem = match.group(3).lower()
    if meridiem == "pm" and hour != 12:
        hour += 12
    if meridiem == "am" and hour == 12:
        hour = 0
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}:00"


def parse_hours_time(text: str) -> str | None:
    value = parse_time_value(text)
    return value[:5] if value else None


def resolve_effective_date(text: str, *, today: date | None = None) -> str | None:
    """Resolve an effective date without rolling a recently elapsed date forward."""

    today = today or date.today()
    for match in SLASH_DATE_RE.finditer(text):
        month = int(match.group(1))
        day = int(match.group(2))
        year_text = match.group(3)
        year = today.year if not year_text else (2000 + int(year_text) if len(year_text) == 2 else int(year_text))
        try:
            return date(year, month, day).isoformat()
        except ValueError:
            continue
    for match in MONTH_DAY_RE.finditer(text):
        month = MONTHS[match.group(1).lower().rstrip(".")]
        year = int(match.group(3)) if match.group(3) else today.year
        try:
            return date(year, month, int(match.group(2))).isoformat()
        except ValueError:
            continue
    return None


def structured_hours_change(text: str, *, today: date | None = None) -> dict[str, Any] | None:
    """Extract a permanent weekly-hours proposal from one official-source artifact."""

    text_lc = text.lower()
    if "hours" not in text_lc or not any(term in text_lc for term in ("new", "change", "effective", "permanent")):
        return None
    if any(term in text_lc for term in ("holiday", "today only", "tomorrow only", "temporary")):
        return None

    if "weekend" in text_lc:
        day_keys = ["6", "0"]
        day_labels = ["Saturday", "Sunday"]
    else:
        day_labels = [label.title() for label in HOURS_DAY_KEYS if re.search(rf"\b{label}\b", text_lc)]
        day_keys = [HOURS_DAY_KEYS[label.lower()] for label in day_labels]
    if not day_keys:
        return None

    clean_ranges = []
    for match in TIME_RANGE_RE.finditer(text):
        open_time = parse_hours_time(match.group("open"))
        close_time = parse_hours_time(match.group("close"))
        if open_time and close_time and open_time != close_time:
            clean_ranges.append((open_time, close_time))

    ambiguous_extraction = False
    if clean_ranges:
        open_time, close_time = clean_ranges[0]
        if any(item != clean_ranges[0] for item in clean_ranges[1:]):
            return None
    else:
        unique_times: list[str] = []
        for token in TIME_TOKEN_RE.findall(text):
            value = parse_hours_time(token)
            if value and value not in unique_times:
                unique_times.append(value)
        if len(unique_times) != 2 or unique_times[0] == unique_times[1]:
            return None
        open_time, close_time = unique_times
        ambiguous_extraction = True

    effective_date = resolve_effective_date(text, today=today)
    explicit_permanent = "permanent" in text_lc
    explicit_change = bool(re.search(r"\b(new|changed?|changing)\b.{0,24}\bhours\b|\bhours\b.{0,24}\b(change|effective|permanent)\b", text_lc))
    auto_promote = bool(clean_ranges and effective_date and explicit_change and explicit_permanent and not ambiguous_extraction)
    weekly_hours = {key: [{"open": open_time, "close": close_time}] for key in day_keys}
    day_display = " & ".join(day_labels)
    return {
        "type": "venue_hours",
        "change_kind": "permanent_weekly",
        "weekly_hours": weekly_hours,
        "effective_date": effective_date,
        "display": f"{day_display} · {open_time}–{close_time}",
        "note": f"Official social source posted permanent {day_display.lower()} hours of {open_time}–{close_time}.",
        "auto_promote": auto_promote,
        "extraction": "clear" if auto_promote else "review",
    }


def explicit_social_dates(text: str, today: date) -> set[date]:
    explicit_dates: set[date] = set()
    for match in MONTH_DAY_RE.finditer(text):
        month = MONTHS[match.group(1).lower().rstrip(".")]
        day = int(match.group(2))
        year = int(match.group(3)) if match.group(3) else today.year
        try:
            candidate = date(year, month, day)
        except ValueError:
            continue
        explicit_dates.add(candidate)

    for match in SLASH_DATE_RE.finditer(text):
        preceding = text[max(0, match.start() - 25):match.start()]
        if re.search(r"\b(?:brackets?|power(?: level)?|rounds?)\s*[:#-]?\s*$", preceding, re.I):
            continue
        month = int(match.group(1))
        day = int(match.group(2))
        year_text = match.group(3)
        year = today.year
        if year_text:
            year = 2000 + int(year_text) if len(year_text) == 2 else int(year_text)
        try:
            candidate = date(year, month, day)
        except ValueError:
            continue
        explicit_dates.add(candidate)
    return explicit_dates


def resolve_social_date(text: str, *, today: date | None = None) -> str | None:
    today = today or survey_day()
    lowered = text.lower()
    explicit_dates = explicit_social_dates(text, today)
    if explicit_dates:
        return next(iter(explicit_dates)).isoformat() if len(explicit_dates) == 1 else None
    if re.search(r"\btomorrow\b", lowered):
        return (today + timedelta(days=1)).isoformat()
    if re.search(r"\b(?:today|tonight)\b", lowered):
        return today.isoformat()
    weekday_match = re.search(
        r"\b(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b",
        lowered,
    )
    if weekday_match:
        return (today + timedelta(days=(WEEKDAYS[weekday_match.group(1)] - today.weekday()) % 7)).isoformat()
    return None


def has_actionable_timing(text: str) -> bool:
    return bool(resolve_social_date(text) and parse_time_value(text))


def has_clear_social_event_fact(text: str) -> bool:
    text_lc = text.lower()
    return (
        any(term in text_lc for term in STRONG_EVENT_TERMS)
        and any(term in text_lc for term in MTG_TERMS)
        and has_actionable_timing(text)
    )


def event_format_from_text(text_lc: str) -> tuple[str, str, str]:
    if "prerelease" in text_lc:
        return "Prerelease", "Prerelease", "Prerelease"
    if "draft" in text_lc:
        return "Draft", "Draft", "Draft"
    if "commander" in text_lc or "edh" in text_lc:
        return "Commander", "Commander", "Commander"
    if "standard" in text_lc:
        return "Standard", "Standard", "Standard"
    if "modern" in text_lc:
        return "Modern", "Modern", "Modern"
    if "pauper" in text_lc:
        return "Pauper", "Pauper", "Pauper"
    return "MTG", "MTG", "Magic event"


def post_url(platform: str, candidate: dict) -> str | None:
    parsed = urlparse(str(candidate.get("link") or ""))
    host = (parsed.hostname or "").lower()
    domain = "instagram.com" if platform == "instagram" else "facebook.com"
    pattern = r"^/(?:[^/]+/)?(?:p|reel|stories)/[^/]+" if platform == "instagram" else r"/(?:posts|events|photos|videos|reel)/[^/]+"
    if parsed.scheme != "https" or not (host == domain or host.endswith("." + domain)) or not re.search(pattern, parsed.path):
        return None
    return parsed._replace(query="", fragment="", path=parsed.path.rstrip("/") + "/").geturl()


def structured_social_event(source: SocialSource, *, platform: str, probe: dict[str, Any], artifact_index: int | None) -> dict[str, str] | None:
    if artifact_index is None or source.venue_count != 1 or probe.get("surfaceStatus") not in READABLE_SOCIAL_STATUSES:
        return None
    media = probe.get("visibleSlice", {}).get("mediaCandidates") or []
    if artifact_index < 0 or artifact_index >= len(media):
        return None
    candidate = media[artifact_index]
    raw = candidate_text_raw(candidate)
    text_lc = raw.lower()
    if not any(term in text_lc for term in STRONG_EVENT_TERMS) or any(term in text_lc for term in URGENT_OPERATIONAL_TERMS):
        return None
    posted = None
    try:
        timestamp = datetime.fromisoformat(str(candidate.get("publishedAt") or "").replace("Z", "+00:00"))
        if timestamp.tzinfo is not None:
            posted = timestamp.astimezone(PACIFIC).date()
    except ValueError:
        pass
    if not explicit_social_dates(raw, posted or survey_day()) and (posted is None or posted > survey_day()):
        return None
    occurrence_date = resolve_social_date(raw, today=posted or survey_day())
    start_time = parse_time_value(raw)
    if not occurrence_date or not start_time or occurrence_date < survey_day().isoformat():
        return None
    title, fmt, event_type = event_format_from_text(text_lc)
    if title == "MTG" and not any(term in text_lc for term in ("magic", "mtg")):
        return None
    source_url = post_url(platform, candidate)
    if not source_url:
        return None
    digest = hashlib.sha256(source_url.encode("utf-8")).hexdigest()[:12]
    time_range = TIME_RANGE_RE.search(raw)
    end_time = parse_time_value(time_range["close"]) if time_range and parse_time_value(time_range["open"]) == start_time else None
    summary = f"{source.venue_name} {platform.title()} lists {title} on {occurrence_date} at {start_time[:5]}."
    content_key = hashlib.sha256(f"{title}:{start_time}:{end_time}".encode("utf-8")).hexdigest()[:10]
    return {
        "idempotency_key": f"social-{platform}-{source.venue_id}-{occurrence_date}-{digest}-{content_key}",
        "venue_id": source.venue_id,
        "occurrence_id": f"social-{platform}-{source.source_id}-{occurrence_date}-{digest}",
        "occurrence_date": occurrence_date,
        "start_time": start_time,
        "end_time": end_time or "",
        "source_id": f"src-social-post-{platform}-{digest}",
        "source_label": f"{source.venue_name} {platform.title()} event post",
        "source_url": source_url,
        "source_type": platform,
        "title": title,
        "format": fmt,
        "event_type": event_type,
        "summary": summary,
        "details": summary,
        "attention_summary": summary,
    }


def stable_probe_fingerprint(platform: str, source: SocialSource, probe: dict[str, Any]) -> str:
    """Content-derived fingerprint for idempotent social checks."""

    visible = probe.get("visibleSlice") or {}
    classification = probe.get("classification") or {}
    body = str(visible.get("bodyTextSample") or "")
    body = re.sub(r"Scan the QR code.*?(?:Log In|Create new account|$)", "", body, flags=re.I | re.S)
    body = re.sub(r"\b[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}\b", "", body)
    body = re.sub(r"\s+", " ", body).strip()[:2500]

    links = []
    for item in visible.get("candidateLinks") or []:
        url = str(item.get("url") or "").split("?", 1)[0]
        text = re.sub(r"\s+", " ", str(item.get("text") or "")).strip()
        links.append({"url": url, "text": text})

    media = []
    for item in visible.get("mediaCandidates") or []:
        src = str(item.get("src") or "").split("?", 1)[0]
        link = str(item.get("link") or "").split("?", 1)[0]
        alt = re.sub(r"\s+", " ", str(item.get("alt") or "")).strip()
        nearby = re.sub(r"\s+", " ", str(item.get("nearbyText") or "")).strip()[:300]
        media.append({"src": src, "link": link, "alt": alt, "nearby": nearby})

    payload = {
        "platform": platform,
        "source_id": source.source_id,
        "status": probe.get("surfaceStatus"),
        "terms": classification,
        "body": body,
        "links": links[:12],
        "media": media[:12],
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=True).encode("utf-8")).hexdigest()
    return digest[:24]


def ranked_artifact_candidates(probe: dict[str, Any]) -> list[tuple[int, str]]:
    candidates = probe.get("visibleSlice", {}).get("mediaCandidates") or []
    ranked = []
    for index, candidate in enumerate(candidates):
        text = candidate_text(candidate)
        if any(term in text for term in NON_MTG_GAME_TERMS) and not any(
            term in text for term in ("magic", "mtg", "commander", "fnm", "standard", "modern", "pauper", "hobbit")
        ):
            continue
        mtg_score = sum(1 for term in MTG_TERMS if term in text)
        event_score = sum(1 for term in EVENTISH_TERMS if term in text)
        strong_event_score = sum(1 for term in STRONG_EVENT_TERMS if term in text)
        operational_score = sum(1 for term in URGENT_OPERATIONAL_TERMS if term in text)
        has_specific_date = bool(
            DATE_WORD_RE.search(text) or MONTH_DAY_RE.search(text) or SLASH_DATE_RE.search(text)
        )
        event_candidate = has_clear_social_event_fact(candidate_text_raw(candidate))
        operational_candidate = bool(operational_score and has_specific_date)
        promo_candidate = bool(
            mtg_score
            and has_specific_date
            and any(term in text for term in PROMO_SIGNAL_TERMS)
        )
        if not (event_candidate or operational_candidate or promo_candidate):
            continue
        score = (
            (mtg_score * 10)
            + (event_score * 2)
            + (strong_event_score * 5)
            + (operational_score * 12)
            + (8 if promo_candidate else 0)
            + (10 if has_specific_date else 0)
        )
        if score > 0:
            reason = (
                f"mtg_terms={mtg_score}, eventish_terms={event_score}, "
                f"strong_event_terms={strong_event_score}, operational_terms={operational_score}"
            )
            ranked.append((score, index, reason))
    return [(index, reason) for _, index, reason in sorted(ranked, key=lambda item: -item[0])]


def choose_artifact_candidate(probe: dict[str, Any]) -> tuple[int | None, str]:
    return next(iter(ranked_artifact_candidates(probe)), (None, "no media candidate"))


def compact_probe_text(probe: dict[str, Any], artifact_index: int | None) -> str:
    """Return only one specific media candidate, never profile/page chrome."""

    visible = probe.get("visibleSlice") or {}
    media = visible.get("mediaCandidates") or []
    if artifact_index is None or artifact_index < 0 or artifact_index >= len(media):
        return ""
    return re.sub(r"\s+", " ", candidate_text_raw(media[artifact_index])).strip()


def signal_from_probe(
    source: SocialSource,
    *,
    platform: str,
    probe: dict[str, Any],
    artifact_index: int | None,
    fingerprint: str,
    materiality: str,
) -> dict[str, Any] | None:
    text = compact_probe_text(probe, artifact_index)
    if not text:
        return None
    text_lc = text.lower()
    has_urgent_ops = any(term in text_lc for term in URGENT_OPERATIONAL_TERMS)
    has_specific_date = bool(
        DATE_WORD_RE.search(text_lc) or MONTH_DAY_RE.search(text_lc) or SLASH_DATE_RE.search(text_lc)
    )
    has_promo = (
        any(term in text_lc for term in PROMO_SIGNAL_TERMS)
        and any(term in text_lc for term in MTG_TERMS)
        and has_specific_date
    )
    if has_urgent_ops and not (
        any(term in text_lc for term in ("closed", "cancel", "cancelled", "canceled", "no events", "hours"))
        and has_specific_date
    ):
        return None
    if not (has_urgent_ops or has_promo):
        return None

    platform_label = platform.title()
    excerpt = text[:420].strip()
    if has_urgent_ops:
        category = "operational"
        priority = "high"
        hours_change = structured_hours_change(text)
        if hours_change and source.venue_count != 1:
            hours_change["auto_promote"] = False
            hours_change["extraction"] = "review"
            hours_change["note"] += " The source is linked to multiple venue records, so branch applicability requires review."
        if hours_change:
            promotion_target = "venue_hours"
            status = "new" if hours_change["auto_promote"] else "needs_followup"
            summary = f"{source.venue_name} posted changed store hours."
            action = (
                "Hours were promoted from a clear official-source announcement."
                if hours_change["auto_promote"]
                else "Confirm or reject the proposed hours shown in the app."
            )
        else:
            promotion_target = "personal_reminder"
            status = "new"
            summary = f"{source.venue_name} has a {platform_label} operational update."
            action = "Open the source before planning around this store."
    else:
        category = "event_opportunity"
        priority = "normal"
        promotion_target = "event_opportunity"
        status = "new"
        hours_change = None
        summary = f"{source.venue_name} has a {platform_label} promo or event-adjacent opportunity."
        action = "Open the source and decide whether the promo matters for planning."

    details = f"{excerpt}\n\nDetected by bounded {platform} survey. Source was not treated as secondary to WPN."
    signal_key = f"social:{platform}:{source.source_id}:{category}:{fingerprint[:12]}"
    return {
        "id": signal_key,
        "dedupe_key": signal_key,
        "category": category,
        "priority": priority,
        "status": status,
        "summary": summary,
        "details": details[:1800],
        "confidence": "high" if hours_change and hours_change["auto_promote"] else ("medium" if materiality != "low" else "low"),
        "suggested_action": action,
        "promotion_target": promotion_target,
        "proposed_change": hours_change,
        "auto_promote": bool(hours_change and hours_change["auto_promote"]),
        "evidence_url": str(
            (probe.get("visibleSlice", {}).get("mediaCandidates") or [])[artifact_index].get("link")
            or source.url
        ),
    }


def run_social_event_promotion(
    event: dict[str, str],
    *,
    live: bool,
    source_artifact_id: str | None = None,
) -> tuple[int, str]:
    command = [
        blessed_python(),
        str(EVENT_SCRIPT),
        "official-event",
        "--idempotency-key",
        event["idempotency_key"],
        "--venue-id",
        event["venue_id"],
        "--series-id",
        "social-observation",
        "--occurrence-id",
        event["occurrence_id"],
        "--occurrence-date",
        event["occurrence_date"],
        "--start-time",
        event["start_time"],
        "--source-id",
        event["source_id"],
        "--source-label",
        event["source_label"],
        "--source-url",
        event["source_url"],
        "--source-type",
        event["source_type"],
        "--title",
        event["title"],
        "--format",
        event["format"],
        "--event-type",
        event["event_type"],
        "--summary",
        event["summary"],
        "--details",
        event["details"],
        "--attention-category",
        "event_opportunity",
        "--attention-priority",
        "normal",
        "--attention-summary",
        event["attention_summary"],
        "--suggested-action",
        "Review the source post if you need extra context; the event was promoted from a structured social finding.",
    ]
    if source_artifact_id:
        command.extend(["--source-artifact-id", source_artifact_id])
    if event.get("end_time"):
        command.extend(["--end-time", event["end_time"]])
    if live:
        command.extend(["--live", "--execute"])
    result = run_command(command, timeout=180)
    if result.stdout:
        print(result.stdout.strip())
    if result.stderr:
        print(result.stderr.strip(), file=sys.stderr)
    if result.returncode != 0:
        return result.returncode, "failed"
    if live and not re.search(r"^[ \t]*occurrence_id:[ \t]*(?!None\b|null\b)\S+[ \t]*$", result.stdout, re.MULTILINE):
        # The promotion statement's outer SELECT can still have the earlier
        # snapshot. Verify the exact binding in a separate read, not a rerun.
        database_url = resolve_database_url(None)
        if not database_url:
            return 1, "binding_read_unavailable"
        sql = f"""
select occurrence_id from public.event_source_bindings
where source_family = {sql_literal(event['source_type'])}
  and upstream_event_id = {sql_literal(event['occurrence_id'])}
  and occurrence_id is not null
limit 1;
"""
        try:
            if not psql_rows_or_raise(run_psql(sql, database_url)):
                return 1, "no_canonical_occurrence"
        except (RuntimeError, OSError, subprocess.TimeoutExpired):
            return 1, "binding_read_failed"
    return 0, "promoted" if live else "dry_run"


def run_signal_record(
    database_url: str,
    source: SocialSource,
    signal: dict[str, Any],
    *,
    live: bool,
) -> tuple[int, str]:
    proposal_sql = (
        "null"
        if signal.get("proposed_change") is None
        else f"{sql_literal(json.dumps(signal['proposed_change']))}::jsonb"
    )
    sql = f"""
insert into public.signals (
  id, category, priority, status, source_id, captured_at, observed_at,
  related_entity_type, related_entity_id, summary, details, evidence_url,
  confidence, suggested_action, promotion_target, proposed_change, dedupe_key
) values (
  {sql_literal(signal['id'])},
  {sql_literal(signal['category'])},
  {sql_literal(signal['priority'])},
  {sql_literal(signal['status'])},
  {sql_literal(source.source_id)},
  timezone('utc', now()),
  timezone('utc', now()),
  'venue',
  {sql_literal(source.venue_id)},
  {sql_literal(signal['summary'])},
  {sql_literal(signal['details'])},
  {sql_literal(signal['evidence_url'])},
  {sql_literal(signal['confidence'])},
  {sql_literal(signal['suggested_action'])},
  {sql_literal(signal['promotion_target'])},
  {proposal_sql},
  {sql_literal(signal['dedupe_key'])}
)
on conflict (dedupe_key) where dedupe_key is not null do update
set updated_at = timezone('utc', now()),
    source_id = excluded.source_id,
    evidence_url = excluded.evidence_url,
    details = excluded.details,
    suggested_action = excluded.suggested_action,
    proposed_change = excluded.proposed_change,
    promotion_target = excluded.promotion_target,
    status = case
      when public.signals.status in ('promoted', 'dismissed') then public.signals.status
      else excluded.status
    end
returning id, category, priority, status;
"""
    if not live:
        print(
            json.dumps(
                {
                    "signal": {
                        "dryRun": True,
                        "id": signal["id"],
                        "category": signal["category"],
                        "priority": signal["priority"],
                        "summary": signal["summary"],
                    }
                },
                indent=2,
            )
        )
        return 0, "dry_run"
    result = run_psql(sql, database_url)
    if result.returncode != 0:
        print(result.stderr.strip(), file=sys.stderr)
        return result.returncode, "failed"
    rows = psql_rows_or_raise(result)
    print(json.dumps({"signal": rows[0] if rows else {"status": "unknown"}}, indent=2))
    return 0, "ok"


def run_hours_signal_promotion(database_url: str, signal_id: str, *, live: bool) -> tuple[int, str]:
    if not live:
        return 0, "dry_run"
    result = run_psql(
        f"select public.promote_venue_hours_signal({sql_literal(signal_id)}) as result;",
        database_url,
    )
    if result.returncode != 0:
        print(result.stderr.strip(), file=sys.stderr)
        return result.returncode, "failed"
    rows = psql_rows_or_raise(result)
    print(json.dumps({"hoursPromotion": rows[0] if rows else {"status": "unknown"}}, indent=2))
    return 0, "promoted"


def summarize_probe(probe: dict[str, Any], artifact_reason: str, *, platform: str) -> tuple[str, str, bool, str]:
    classification = probe.get("classification") or {}
    surface_status = probe.get("surfaceStatus") or "unknown"
    matched_mtg = classification.get("matchedMtgTerms") or []
    matched_ops = classification.get("matchedOperationalTerms") or []
    if surface_status not in READABLE_SOCIAL_STATUSES:
        return "route_found_content_not_inspected", "Profile route did not expose a clean bounded post slice.", False, "low"
    media = (probe.get("visibleSlice") or {}).get("mediaCandidates") or []
    if not any(post_url(platform, candidate) and candidate_text_raw(candidate) for candidate in media):
        return "route_found_content_not_inspected", "Profile showed no readable post evidence in the bounded slice.", False, "low"
    has_artifact = not artifact_reason.startswith("no ")
    platform_label = platform.title()
    if has_artifact and matched_ops:
        return (
            "inspected_current",
            f"Readable {platform_label} profile with MTG and operational/event-adjacent terms; artifact candidate {artifact_reason}.",
            True,
            "medium",
        )
    if has_artifact:
        return (
            "inspected_current",
            f"Readable {platform_label} profile with MTG-relevant terms; artifact candidate {artifact_reason}.",
            True,
            "low",
        )
    if matched_mtg:
        return (
            "inspected_thin",
            f"Readable {platform_label} profile had MTG-adjacent text, but no strong event-like media candidate in the bounded slice.",
            False,
            "low",
        )
    return "not_material", f"Readable {platform_label} profile, but bounded slice did not show MTG-relevant content.", False, "low"


def run_surface_record(
    source: SocialSource,
    *,
    platform: str,
    disposition: str,
    summary: str,
    useful: bool,
    materiality: str,
    fingerprint: str,
    live: bool,
    reopen_trigger: str | None,
    monitoring_mode: str = "weekly",
) -> int:
    command = [
        blessed_python(),
        str(SURFACE_SCRIPT),
        "--idempotency-key",
        f"social-survey-{platform}-{source.venue_id}-{survey_day()}-{fingerprint}",
        "--entity-type",
        "venue",
        "--entity-id",
        source.venue_id,
        "--surface-type",
        platform,
        "--disposition",
        disposition,
        "--source-id",
        source.source_id,
        "--summary",
        summary,
        "--materiality",
        materiality,
        "--monitoring-mode",
        monitoring_mode,
        "--content-fingerprint",
        fingerprint,
    ]
    if useful:
        command.append("--useful")
    if reopen_trigger:
        command.extend(["--reopen-trigger", reopen_trigger])
    if live:
        command.extend(["--live", "--execute"])
    result = run_command(command, timeout=120)
    if result.stdout:
        print(result.stdout.strip())
    if result.stderr:
        print(result.stderr.strip(), file=sys.stderr)
    return result.returncode


def run_artifact_ingest(
    source: SocialSource,
    *,
    platform: str,
    probe_path: Path,
    index: int,
    summary: str,
    materiality: str,
    fingerprint: str,
    live: bool,
) -> tuple[int, str | None]:
    command = [
        blessed_python(),
        str(ARTIFACT_SCRIPT),
        "--probe-json",
        str(probe_path),
        "--index",
        str(index),
        "--idempotency-key",
        f"social-survey-artifact-{platform}-{source.venue_id}-{fingerprint}",
        "--source-id",
        source.source_id,
        "--target-type",
        "venue",
        "--target-id",
        source.venue_id,
        "--relationship",
        "social_evidence",
        "--summary",
        summary,
        "--analysis-status",
        "partial" if materiality == "low" else "analyzed",
        "--confidence",
        "medium" if materiality != "low" else "low",
    ]
    if live:
        command.append("--live")
    result = run_command(command, timeout=180)
    artifact_id = parse_artifact_id(result.stdout or "")
    if result.stdout:
        print(result.stdout.strip())
    if result.stderr:
        print(result.stderr.strip(), file=sys.stderr)
    return result.returncode, artifact_id


def parse_artifact_id(output: str) -> str | None:
    for line in output.splitlines():
        match = re.match(r"\s*artifact_id:\s*([0-9a-fA-F-]{36})\s*$", line)
        if match:
            return match.group(1)
    return None


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=["instagram", "facebook"], default="instagram")
    parser.add_argument("--limit", type=int, default=5)
    parser.add_argument("--venue-id", action="append", default=[], help="Limit to one or more specific venue IDs.")
    parser.add_argument("--max-links", type=int, default=12)
    parser.add_argument("--max-scrolls", type=int, default=2)
    parser.add_argument("--live", action="store_true", help="Write surface checks/artifacts. Default is dry-run.")
    parser.add_argument(
        "--include-suppressed",
        action="store_true",
        help="Allow an explicit pilot to inspect sources that are not currently due.",
    )
    parser.add_argument(
        "--reopen-trigger",
        choices=["access_changed", "new_lead", "user_request"],
        help="Use only for an explicit bounded recheck of a currently suppressed surface.",
    )
    parser.add_argument("--database-url")
    return parser


def process_candidates(
    source: SocialSource, *, platform: str, probe: dict, probe_path: Path,
    live: bool, database_url: str, materiality: str,
) -> tuple[list[dict], int]:
    if probe.get("surfaceStatus") not in READABLE_SOCIAL_STATUSES:
        return [], 0
    results = []
    failures = 0
    seen_posts: set[str] = set()
    media = (probe.get("visibleSlice") or {}).get("mediaCandidates") or []
    for index, _ in ranked_artifact_candidates(probe):
        candidate = media[index]
        url = post_url(platform, candidate)
        if not url or url in seen_posts:
            continue
        fingerprint = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
        event = structured_social_event(source, platform=platform, probe=probe, artifact_index=index)
        signal = signal_from_probe(
            source, platform=platform, probe=probe, artifact_index=index,
            fingerprint=fingerprint, materiality=materiality,
        )
        if not event and not signal:
            continue
        seen_posts.add(url)
        if signal:
            signal["evidence_url"] = url
        artifact_code, artifact_id = run_artifact_ingest(
            source, platform=platform, probe_path=probe_path, index=index,
            summary=f"{source.venue_name} {platform.title()} post retained as evidence.",
            materiality=materiality, fingerprint=fingerprint, live=live,
        )
        failures += bool(artifact_code)
        event_status = "skipped"
        signal_status = "skipped"
        if event and not artifact_code:
            event_code, event_status = run_social_event_promotion(event, live=live, source_artifact_id=artifact_id)
            failures += bool(event_code)
        if signal and not artifact_code:
            signal_code, signal_status = run_signal_record(database_url, source, signal, live=live)
            failures += bool(signal_code)
            if not signal_code and signal.get("auto_promote"):
                promotion_code, signal_status = run_hours_signal_promotion(database_url, signal["id"], live=live)
                failures += bool(promotion_code)
        results.append({
            "artifact_index": index,
            "artifact_ingest": "failed" if artifact_code else "ok",
            "event_promotion": event_status,
            "signal": signal_status,
        })
    return results, failures


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    started = time.perf_counter()
    database_url = resolve_database_url(args.database_url)
    if not database_url:
        raise SystemExit("SUPABASE_DB_URL or .codex-secrets/supabase-db-url.txt is required")

    include_suppressed = bool(args.include_suppressed or args.venue_id or args.reopen_trigger)
    sources = query_sources(
        database_url,
        platform=args.platform,
        limit=args.limit,
        include_ids=args.venue_id,
        include_suppressed=include_suppressed,
    )
    if not sources:
        print("\nSocial surveyor summary")
        print(
            json.dumps(
                {
                    "status": "skipped",
                    "reason": f"No {args.platform} sources matched the requested scope",
                    "live": bool(args.live),
                    "elapsedSeconds": round(time.perf_counter() - started, 1),
                    "results": [],
                },
                indent=2,
            )
        )
        return 0

    print(f"Social surveyor mode: {'LIVE' if args.live else 'DRY RUN'}")
    print(f"{args.platform.title()} sources: {len(sources)}")
    results: list[dict[str, Any]] = []
    failures = 0

    for ordinal, source in enumerate(sources, start=1):
        print(f"\n[{ordinal}/{len(sources)}] {source.venue_name} ({source.venue_id})")
        probe_path, probe, error = probe_source(
            source,
            platform=args.platform,
            max_links=args.max_links,
            max_scrolls=args.max_scrolls,
        )
        if error or not probe_path or not probe:
            run_surface_record(
                source,
                platform=args.platform,
                disposition="route_found_content_not_inspected",
                summary=f"{args.platform.title()} probe failed or was blocked; retry on the next daily pass.",
                useful=False,
                materiality="low",
                fingerprint="probe-failed",
                live=args.live,
                reopen_trigger=args.reopen_trigger,
                monitoring_mode="daily",
            )
            failures += 1
            results.append({"venue": source.venue_name, "status": "probe_failed", "error": error})
            continue

        _, artifact_reason = choose_artifact_candidate(probe)
        disposition, summary, useful, materiality = summarize_probe(probe, artifact_reason, platform=args.platform)
        fingerprint = stable_probe_fingerprint(args.platform, source, probe)
        reads_failed = disposition == "route_found_content_not_inspected"
        post_results, post_failures = process_candidates(
            source, platform=args.platform, probe=probe, probe_path=probe_path,
            live=args.live, database_url=database_url, materiality=materiality,
        )
        failures += post_failures + bool(reads_failed)
        retry = reads_failed or bool(post_failures)
        if not retry and useful and not post_results:
            disposition = "inspected_thin"
            summary = f"No current dated event or operational change could be confirmed in the {args.platform.title()} slice."
            useful = False
        if post_failures:
            disposition = "route_found_content_not_inspected"
            summary = f"{args.platform.title()} posts were read, but at least one finding did not finish processing; retry on the next daily pass."
            useful = False
            fingerprint = f"{fingerprint}-processing-incomplete"
        surface_code = run_surface_record(
            source,
            platform=args.platform,
            disposition=disposition,
            summary=summary,
            useful=useful,
            materiality=materiality,
            fingerprint=fingerprint,
            live=args.live,
            reopen_trigger=args.reopen_trigger,
            monitoring_mode="daily" if retry else "weekly",
        )
        failures += 1 if surface_code else 0

        classification = probe.get("classification") or {}
        results.append(
            {
                "venue": source.venue_name,
                "venue_id": source.venue_id,
                "surface_status": probe.get("surfaceStatus"),
                "disposition": disposition,
                "materiality": materiality,
                "matched_mtg_terms": classification.get("matchedMtgTerms") or [],
                "matched_operational_terms": classification.get("matchedOperationalTerms") or [],
                "posts": post_results,
                "coverage_record": "failed" if surface_code else "retry" if retry else "ok",
            }
        )

    print("\nSocial surveyor summary")
    print(
        json.dumps(
            {
                "status": "ok" if failures == 0 else "review",
                "live": bool(args.live),
                "elapsedSeconds": round(time.perf_counter() - started, 1),
                "results": results,
            },
            indent=2,
        )
    )
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

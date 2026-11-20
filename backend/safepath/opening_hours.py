"""Parse OSM ``opening_hours`` strings into weekly time windows.

A week is split into 15-minute slots starting Monday 00:00 (672 slots). ``parse`` returns a
boolean array of open slots, or ``None`` when the value is missing or uses syntax we don't
model (comments, sunrise/sunset, nth weekdays). Unknown is kept distinct from closed:
the router never counts a business as open without evidence.

Supported subset (covers the large majority of OSM values in Waterloo–Kitchener):
``24/7``; rules separated by ``;`` (later rules override the days they name) or by ``,`` before
a day selector (additional rules); day lists and ranges (``Mo-Fr``, ``Mo,We``, ``Su-Tu``);
time lists (``09:00-12:00,13:00-17:00``); times past midnight (``22:00-03:00``, ``18:00-26:00``);
open-ended ``22:00+`` (taken as 4 hours); ``off`` / ``closed``. ``PH`` and month/date rules
are ignored (we model a regular week).
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache

import numpy as np

SLOT_MINUTES = 15
SLOTS_PER_DAY = 24 * 60 // SLOT_MINUTES
SLOTS_PER_WEEK = 7 * SLOTS_PER_DAY
OPEN_END_MINUTES = 4 * 60

DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]
_DAY_INDEX = {d: i for i, d in enumerate(DAYS)}

# Comments, nth-weekday and solar times make the whole value unknown; month/date rules
# (seasonal hours, holiday exceptions like "Dec 24 off") are skipped individually.
_UNSUPPORTED = re.compile(r"\b(sunrise|sunset|dawn|dusk|easter)\b|\[|\"", re.IGNORECASE)
_DATE_RULE = re.compile(r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|week)\b")
_DAY_TOKEN = r"(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)"
_DAY_SELECTOR = re.compile(rf"^\s*({_DAY_TOKEN}(?:\s*-\s*{_DAY_TOKEN})?(?:\s*,\s*{_DAY_TOKEN}(?:\s*-\s*{_DAY_TOKEN})?)*)\s*:?\s*")
_TIME_RANGE = re.compile(r"^(\d{1,2}):(\d{2})\s*(?:-\s*(\d{1,2}):(\d{2})|(\+))$")
# A comma followed by a day selector starts an additional rule, not another time span.
_ADDITIONAL_RULE = re.compile(rf"(?:(?<=\d)|(?<=\+)|(?<=off)|(?<=closed)),\s*(?={_DAY_TOKEN}\b)")


@lru_cache(maxsize=4096)
def parse(value: str | None) -> np.ndarray | None:
    if not value:
        return None
    text = value.strip()
    if text == "24/7":
        return np.ones(SLOTS_PER_WEEK, dtype=bool)
    if _UNSUPPORTED.search(text):
        return None

    week = np.zeros(SLOTS_PER_WEEK, dtype=bool)
    parsed_any = False
    for group in (g.strip() for g in text.split(";")):
        if not group or _DATE_RULE.search(group):
            continue
        group_week = np.zeros(SLOTS_PER_WEEK, dtype=bool)
        group_days: set[int] = set()
        for rule in _ADDITIONAL_RULE.split(group):
            result = _parse_rule(rule.strip())
            if result is None:
                return None
            days, rule_week = result
            if days is None:  # PH / SH only — public holidays aren't modelled
                continue
            group_days |= days
            group_week |= rule_week
        if not group_days:
            continue
        # A later ";" rule replaces whatever earlier rules said about the days it names.
        # (Simplification: this also clears the previous night's spill-over into those days.)
        for d in group_days:
            week[d * SLOTS_PER_DAY:(d + 1) * SLOTS_PER_DAY] = False
        week |= group_week
        parsed_any = True
    return week if parsed_any else None


def _parse_rule(rule: str) -> tuple[set[int] | None, np.ndarray] | None:
    week = np.zeros(SLOTS_PER_WEEK, dtype=bool)
    m = _DAY_SELECTOR.match(rule)
    if m:
        days = _parse_days(m.group(1))
        rest = rule[m.end():].strip()
        if days is None:
            return None
        if not days:
            return None, week
    else:
        days = set(range(7))
        rest = rule

    rest = rest.lower()
    if rest in ("off", "closed"):
        return days, week
    if rest == "24/7" or rest == "00:00-24:00":
        for d in days:
            week[d * SLOTS_PER_DAY:(d + 1) * SLOTS_PER_DAY] = True
        return days, week
    if not rest:
        return None

    for span in rest.split(","):
        t = _TIME_RANGE.match(span.strip())
        if not t:
            return None
        start = int(t.group(1)) * 60 + int(t.group(2))
        if t.group(5):
            end = start + OPEN_END_MINUTES
        else:
            end = int(t.group(3)) * 60 + int(t.group(4))
            if end <= start:
                end += 24 * 60
        if start >= 24 * 60 or end > 48 * 60:
            return None
        for d in days:
            a = d * SLOTS_PER_DAY + start // SLOT_MINUTES
            b = d * SLOTS_PER_DAY + -(-end // SLOT_MINUTES)
            idx = np.arange(a, b) % SLOTS_PER_WEEK
            week[idx] = True
    return days, week


def _parse_days(selector: str) -> set[int] | None:
    days: set[int] = set()
    for part in selector.split(","):
        part = part.strip()
        if part in ("PH", "SH"):
            continue
        if "-" in part:
            a, b = (p.strip() for p in part.split("-"))
            if a not in _DAY_INDEX or b not in _DAY_INDEX:
                return None
            i, j = _DAY_INDEX[a], _DAY_INDEX[b]
            days.update(range(i, j + 1) if i <= j else [*range(i, 7), *range(j + 1)])
        elif part in _DAY_INDEX:
            days.add(_DAY_INDEX[part])
        else:
            return None
    return days


def slot_of(t: datetime) -> int:
    """Slot index for a local (America/Toronto) datetime."""
    return t.weekday() * SLOTS_PER_DAY + (t.hour * 60 + t.minute) // SLOT_MINUTES


def closes_at(week: np.ndarray, slot: int) -> str | None:
    """Local closing time (HH:MM) if open at ``slot`` and closing within 24 h."""
    if not week[slot]:
        return None
    for k in range(1, SLOTS_PER_DAY + 1):
        s = (slot + k) % SLOTS_PER_WEEK
        if not week[s]:
            minutes = (s % SLOTS_PER_DAY) * SLOT_MINUTES
            return f"{minutes // 60:02d}:{minutes % 60:02d}"
    return None


def to_hex(week: np.ndarray) -> str:
    return np.packbits(week).tobytes().hex()


def from_hex(value: str) -> np.ndarray:
    return np.unpackbits(np.frombuffer(bytes.fromhex(value), dtype=np.uint8))[:SLOTS_PER_WEEK].astype(bool)


def _nth_weekday(year: int, month: int, weekday: int, nth: int) -> date:
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + 7 * (nth - 1))


def _observed_fixed_holiday(year: int, month: int, day: int) -> tuple[date, ...]:
    holiday = date(year, month, day)
    if holiday.weekday() == 5:
        return holiday, holiday + timedelta(days=2)
    if holiday.weekday() == 6:
        return holiday, holiday + timedelta(days=1)
    return (holiday,)


def _christmas_boxing_holidays(year: int) -> tuple[date, ...]:
    christmas = date(year, 12, 25)
    boxing = date(year, 12, 26)
    holidays = {christmas, boxing}

    if christmas.weekday() == 5:  # Christmas Saturday, Boxing Sunday
        holidays.update((christmas + timedelta(days=2), boxing + timedelta(days=2)))
    elif christmas.weekday() == 6:  # Christmas Sunday, Boxing Monday
        holidays.update((christmas + timedelta(days=2), boxing))
    elif boxing.weekday() == 5:  # Christmas weekday, Boxing Saturday
        holidays.add(boxing + timedelta(days=2))

    return tuple(sorted(holidays))


@lru_cache(maxsize=256)
def ontario_public_holidays(year: int) -> tuple[date, ...]:
    """Ontario statutory and widely observed public holidays used by OSM ``PH`` rules."""
    holidays = {
        date(year, 1, 1),
        _nth_weekday(year, 2, 0, 3),
        _nth_weekday(year, 9, 0, 1),
        _nth_weekday(year, 10, 0, 2),
        date(year, 12, 25),
        date(year, 12, 26),
        _nth_weekday(year, 8, 0, 1),
    }
    for month, day in ((1, 1), (7, 1)):
        holidays.update(_observed_fixed_holiday(year, month, day))
    holidays.update(_christmas_boxing_holidays(year))

    may24 = date(year, 5, 24)
    holidays.add(may24 - timedelta(days=may24.weekday()))

    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    lambd = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * lambd) // 451
    month = (h + lambd - 7 * m + 114) // 31
    day = (h + lambd - 7 * m + 114) % 31 + 1
    easter_sunday = date(year, month, day)
    holidays.add(easter_sunday - timedelta(days=2))
    return tuple(sorted(holidays))


def is_public_holiday(when: datetime) -> bool:
    return when.date() in ontario_public_holidays(when.year)


@lru_cache(maxsize=8192)
def is_open_at(value: str | None, when: datetime) -> bool | None:
    """Evaluate one OSM opening-hours value for a real date, including ``PH`` rules."""
    week = parse(value)
    if week is None:
        return None

    is_open = bool(week[slot_of(when)])
    if "PH" not in (value or "") or not is_public_holiday(when):
        return is_open

    minute = when.hour * 60 + when.minute
    for group in (g.strip() for g in (value or "").split(";")):
        for rule in _ADDITIONAL_RULE.split(group):
            m = _DAY_SELECTOR.match(rule.strip())
            if not m:
                continue
            selector = m.group(1)
            if "PH" not in selector:
                continue
            rest = rule[m.end():].strip().lower()
            if rest in ("off", "closed"):
                is_open = False
            elif rest in ("24/7", "00:00-24:00"):
                is_open = True
            else:
                is_open = False
                for span in rest.split(","):
                    t = _TIME_RANGE.match(span.strip())
                    if not t:
                        continue
                    start = int(t.group(1)) * 60 + int(t.group(2))
                    if t.group(5):
                        end = start + OPEN_END_MINUTES
                    else:
                        end = int(t.group(3)) * 60 + int(t.group(4))
                        if end <= start:
                            end += 24 * 60
                    if start <= minute < end:
                        is_open = True
    return is_open


def closes_at_at(value: str | None, when: datetime) -> str | None:
    """Return the next local closing time, honoring public-holiday overrides."""
    if is_open_at(value, when) is not True:
        return None
    local_floor = when.replace(minute=(when.minute // SLOT_MINUTES) * SLOT_MINUTES,
                               second=0, microsecond=0)
    floor_utc = local_floor.astimezone(UTC)
    for k in range(1, SLOTS_PER_DAY + 1):
        candidate = (floor_utc + timedelta(minutes=SLOT_MINUTES * k)).astimezone(when.tzinfo)
        if is_open_at(value, candidate) is not True:
            return candidate.strftime("%H:%M")
    return None

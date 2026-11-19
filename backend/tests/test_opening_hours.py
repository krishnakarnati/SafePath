from datetime import datetime

import pytest

from safepath import opening_hours as oh
from safepath.config import TZ


def is_open(value, y, mo, d, h, mi=0):
    week = oh.parse(value)
    return bool(week[oh.slot_of(datetime(y, mo, d, h, mi, tzinfo=TZ))])


# 2026-11-13 is a Friday.
@pytest.mark.parametrize("value,when,expected", [
    ("24/7", (2026, 11, 13, 3), True),
    ("Mo-Fr 09:00-17:00", (2026, 11, 13, 12), True),
    ("Mo-Fr 09:00-17:00", (2026, 11, 13, 17, 30), False),
    ("Mo-Fr 09:00-17:00", (2026, 11, 14, 12), False),
    ("Mo-Su 11:00-02:00", (2026, 11, 14, 1, 30), True),       # past midnight
    ("Mo-Th,Su 10:00-25:00; Fr-Sa 10:00-26:00", (2026, 11, 14, 1, 45), True),
    ("Mo-Fr 09:00-12:00,13:00-17:00", (2026, 11, 13, 12, 30), False),
    ("Mo-Fr 09:00-21:00; Sa,Su 09:00-18:00; PH off", (2026, 11, 15, 10), True),
    ("Fr,Sa 11:00-02:00, Su-Th 11:00-23:00", (2026, 11, 12, 23, 30), False),
    ("Mo-Tu off, We 21:30-02:30, Th off, Fr-Su 21:30-02:30", (2026, 11, 13, 22), True),
    ("Mo-Su 08:00-22:00; Su off", (2026, 11, 15, 10), False),  # later rule overrides
    ("Su-Tu 10:00-12:00", (2026, 11, 16, 11), True),            # wrapping day range
    ("Mo-Th 09:30-21:00; Fr-Sa 09:30-17:30; PH off; Dec 24 off", (2026, 11, 13, 12), True),
])
def test_parse(value, when, expected):
    assert is_open(value, *when) is expected


@pytest.mark.parametrize("value", [None, "", '"by appointment"', "sunrise-sunset", "Jun: Mo-Fr 10:00-18:00"])
def test_unknown_is_not_closed(value):
    assert oh.parse(value) is None


def test_closes_at_and_hex_roundtrip():
    week = oh.parse("Mo-Su 11:00-02:00")
    slot = oh.slot_of(datetime(2026, 11, 13, 23, 0, tzinfo=TZ))
    assert oh.closes_at(week, slot) == "02:00"
    assert (oh.from_hex(oh.to_hex(week)) == week).all()


@pytest.mark.parametrize("value,when,expected", [
    ("Mo-Fr 09:00-17:00; PH off", (2026, 1, 1, 12), False),
    ("Mo-Fr 09:00-17:00; PH off", (2026, 5, 18, 12), False),
    ("Mo-Su 09:00-17:00, PH 12:00-14:00", (2026, 11, 11, 12, 30), True),
    ("Mo-Su 09:00-17:00, PH 12:00-14:00", (2026, 11, 11, 11), True),
    ("Mo-Su 09:00-17:00, PH 12:00-14:00", (2026, 11, 12, 12, 30), True),
])
def test_ontario_public_holiday_rules(value, when, expected):
    at = datetime(*when, tzinfo=TZ)
    assert oh.is_open_at(value, at) is expected


def test_ontario_holiday_dates():
    assert oh.is_public_holiday(datetime(2026, 1, 1, tzinfo=TZ))
    assert oh.is_public_holiday(datetime(2026, 2, 16, tzinfo=TZ))
    assert oh.is_public_holiday(datetime(2026, 4, 3, tzinfo=TZ))
    assert oh.is_public_holiday(datetime(2026, 5, 18, tzinfo=TZ))
    assert oh.is_public_holiday(datetime(2026, 12, 25, tzinfo=TZ))
    assert not oh.is_public_holiday(datetime(2026, 11, 12, tzinfo=TZ))

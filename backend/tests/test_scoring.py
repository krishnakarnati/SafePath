import numpy as np
import pytest

from safepath import scoring


def test_worked_example_from_the_plan():
    """At 23:00 with lighting weight 2 and business weight 1, a dark 200 m park trail with no
    open businesses costs 760, while 200 m of lit King St with 6 open shops costs 200."""
    weights = {"lighting": 2, "businesses": 1}
    trail = scoring.edge_costs(200, {"lighting": scoring.lighting(0.1, is_night=True),
                                     "businesses": scoring.businesses(0, 200)}, weights)
    king = scoring.edge_costs(200, {"lighting": scoring.lighting(1.0, is_night=True),
                                    "businesses": scoring.businesses(6, 200)}, weights)
    assert trail == pytest.approx(760)
    assert king == pytest.approx(200)
    # So the router will detour up to 560 m to avoid the trail...
    assert trail - king == pytest.approx(560)
    # ...but in daytime the lighting term drops out and the shorter path wins again.
    day = scoring.edge_costs(200, {"lighting": scoring.lighting(0.1, is_night=False),
                                   "businesses": 1.0}, weights)
    assert day == pytest.approx(400) and day < 200 + 560


def test_lighting_is_the_unlit_share_and_only_counts_at_night():
    assert scoring.lighting(np.array([0.1]), is_night=False)[0] == 0
    assert scoring.lighting(np.array([0.1]), is_night=True)[0] == pytest.approx(0.9)
    # No mapped poles: no lighting bonus, same as an unlit street.
    assert scoring.lighting(np.array([0.0]), is_night=True)[0] == 1


@pytest.mark.parametrize("fraction,expected", [(1.0, "lit"), (0.7, "lit"), (0.5, "partial"), (0.1, "none"), (0, "none")])
def test_lighting_class(fraction, expected):
    assert scoring.lighting_class(fraction) == expected


def test_business_penalty_saturates():
    assert scoring.businesses(0, 200) == 1
    assert scoring.businesses(2, 200) == pytest.approx(0.5)
    assert scoring.businesses(4, 200) == 0
    # Segment length is floored at 25 m so tiny segments don't divide by ~0.
    assert scoring.businesses(1, 5) == scoring.businesses(1, 25)


def test_help_point_ramp():
    assert scoring.help_point(100) == 0
    assert scoring.help_point(625) == pytest.approx(0.5)
    assert scoring.help_point(2000) == 1


@pytest.mark.parametrize("hour,weekday,expected", [
    (23, 4, 1.0),   # Friday 23:00
    (1, 5, 1.0),    # early Saturday = Friday night
    (1, 0, 0.5),    # early Monday = Sunday night
    (22, 1, 0.5),   # Tuesday 22:00
    (12, 5, 0.0),   # Saturday noon
])
def test_bar_intensity(hour, weekday, expected):
    assert scoring.bar_intensity(hour, weekday) == expected


def test_personal_multiplier_is_floored():
    assert scoring.edge_costs(100, {}, {}, multiplier=0.1) == pytest.approx(50)


def test_segment_scores():
    s = scoring.segment_scores({"lighting": np.array([0.0, 1.0]), "bars": np.array([0.0, 0.0])},
                               {"lighting": 1, "bars": 1})
    assert s.tolist() == [1.0, 0.5]

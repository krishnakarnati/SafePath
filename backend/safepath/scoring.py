"""Per-factor penalties p_i(e, t) and the segment cost function.

    cost(e, u, t) = length(e) × (1 + Σ_i w_{u,i} · p_i(e, t)) × m_u(e)

Every penalty is in [0, 1]: 0 is comfortable, 1 is the least comfortable. All functions are
vectorised over segments (numpy arrays) and also accept plain floats.
"""

from __future__ import annotations

from collections.abc import Mapping

import numpy as np

from .config import PERSONAL_MULTIPLIER_FLOOR
from .config import THRESHOLDS as T


def lighting(lit_fraction, is_night):
    """Share of the segment outside the lit radius of every light pole; only counts after dark.

    ``is_night`` may be one flag or one per segment (whether it's dark when the walker gets there).
    Segments with no mapped poles get 1 — not a claim that they're dark, just no lighting bonus.
    """
    p = 1.0 - np.clip(np.asarray(lit_fraction, dtype=float), 0.0, 1.0)
    return np.where(np.asarray(is_night, dtype=bool), p, 0.0)


def lighting_class(lit_fraction):
    """'lit' / 'partial' / 'none' (no mapped light poles nearby)."""
    f = np.asarray(lit_fraction, dtype=float)
    return np.where(f >= T.lit_class_min, "lit", np.where(f >= T.partial_class_min, "partial", "none"))


def businesses(open_count, length_m):
    """1 with no open businesses nearby, 0 at ≥ 2 open businesses per 100 m of street."""
    per_100m = np.asarray(open_count, dtype=float) / np.maximum(np.asarray(length_m, float), 25.0) * 100
    return np.clip(1.0 - per_100m / T.business_saturation_per_100m, 0.0, 1.0)


def help_point(distance_m):
    """0 within 250 m of a police station or hospital, 1 beyond 1 km."""
    span = T.help_far_m - T.help_near_m
    return np.clip((np.asarray(distance_m, dtype=float) - T.help_near_m) / span, 0.0, 1.0)


def bars(active_weighted_count):
    """Share of 'bar-area-ness': active late-night bars nearby (weekend nights count fully)."""
    return np.clip(np.asarray(active_weighted_count, dtype=float) / T.bar_saturation, 0.0, 1.0)


def bar_intensity(local_hour, weekday):
    """How much late-night bar activity to expect at this local time (0, 0.5 or 1).

    The late-night window runs 21:00–03:00. Thursday, Friday and Saturday nights count fully,
    other nights half. ``weekday`` is Monday=0; early-morning hours belong to the previous night.
    Accepts scalars or arrays.
    """
    hour, day = np.asarray(local_hour), np.asarray(weekday)
    start, end = T.bar_window_start_h, T.bar_window_end_h
    night_of = np.where(hour >= start, day, (day - 1) % 7)
    in_window = (hour >= start) | (hour < end)
    return np.where(in_window, np.where(np.isin(night_of, (3, 4, 5)), 1.0, 0.5), 0.0)


def edge_costs(length_m, penalties: Mapping[str, np.ndarray], weights: Mapping[str, float],
               multiplier=1.0):
    """Routing cost per segment. Weights and penalties are non-negative, so cost ≥ length × floor."""
    length_m = np.asarray(length_m, dtype=float)
    total = np.zeros_like(length_m)
    for key, w in weights.items():
        if w and key in penalties:
            total = total + float(w) * np.asarray(penalties[key], dtype=float)
    m = np.maximum(np.asarray(multiplier, dtype=float), PERSONAL_MULTIPLIER_FLOOR)
    return length_m * (1.0 + total) * m


def segment_scores(penalties: Mapping[str, np.ndarray], weights: Mapping[str, float]):
    """Comfort score 0–1 per segment: 1 − weighted mean penalty (1 = most comfortable)."""
    active = {k: float(w) for k, w in weights.items() if w and k in penalties}
    wsum = sum(active.values())
    first = next(iter(penalties.values()))
    if wsum == 0:
        return np.ones_like(np.asarray(first, dtype=float))
    acc = sum(w * np.asarray(penalties[k], dtype=float) for k, w in active.items())
    return 1.0 - acc / wsum

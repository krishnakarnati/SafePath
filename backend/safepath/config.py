"""Settings, factor definitions and the thresholds the user study will tune."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from zoneinfo import ZoneInfo

BACKEND_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SAFEPATH_DATA_DIR", BACKEND_DIR / "data"))
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
FEATURE_STORE_PATH = PROCESSED_DIR / "feature_store.json.gz"
FEATURE_ARRAYS_PATH = PROCESSED_DIR / "feature_store.npz"
STUDY_AREA_PATH = DATA_DIR / "study_area.geojson"
SERVICE_AREA_CITIES = "Kitchener, Waterloo or Cambridge"
STUDY_TRIPS_PATH = DATA_DIR / "study_trips.json"

DATABASE_URL = os.environ.get("DATABASE_URL")
DATA_SOURCE = os.environ.get("SAFEPATH_DATA_SOURCE", "file")
CORS_ORIGINS = [o.strip() for o in os.environ.get("CORS_ORIGINS", "*").split(",") if o.strip()]

TZ = ZoneInfo("America/Toronto")
CITY_LAT, CITY_LNG = 43.4643, -80.5204
UTM_EPSG = 32617

WALK_SPEED_MPS = 1.3
MAX_SNAP_DISTANCE_M = 400

DISCLAIMER = (
    "SafePath estimates how comfortable a walk is likely to feel from lighting, open businesses "
    "and street activity. It does not guarantee safety."
)
ATTRIBUTION = [
    "© OpenStreetMap contributors",
    "Streetlights: City of Kitchener Open Data (Open Government Licence – Kitchener)",
]


@dataclass(frozen=True)
class Factor:
    key: str
    label: str
    description: str
    default_weight: float
    min: float = 0.0
    max: float = 3.0


FACTORS = [
    Factor("lighting", "Street lighting",
           "Prefer streets near mapped light poles. Only counts after dark.", 2.0),
    Factor("businesses", "Open businesses",
           "Prefer streets with shops, cafés and restaurants open at your departure time.", 1.0),
    Factor("police", "Near police or hospital",
           "Prefer streets close to a police station or hospital. Optional — off by default.", 0.0),
    Factor("bars", "Avoid late-night bar areas",
           "Avoid streets next to bars and nightclubs during late-night hours.", 1.0),
]
FACTOR_KEYS = [f.key for f in FACTORS]
DEFAULT_WEIGHTS = {f.key: f.default_weight for f in FACTORS}

BALANCED_SCALE = 0.4  # balanced = user weights × this; fastest = all weights 0

# Shared user reports: a small bonus factor, not a user setting.
REPORT_WEIGHT = 0.5
REPORT_MIN_SESSIONS = 3        # independent sessions before a street is affected
REPORT_HALF_LIFE_DAYS = 30
REPORT_REFRESH_S = 60
REPORT_LOCATION_MAX_M = 50.0   # a located report snaps to the nearest street within this

# Recent reports (#57): reports from several people nearby steer routes away for a few hours.
RECENT_REPORT_MIN_SESSIONS = 2
RECENT_REPORT_CLUSTER_M = 150.0       # reports this close in space...
RECENT_REPORT_WINDOW_H = 2.0          # ...and time are about the same place
RECENT_REPORT_DURATION_H = 6.0        # area lasts this long after its latest report
RECENT_REPORT_AREA_M = 75.0           # streets this close to the area's centre are affected
RECENT_REPORT_PENALTY = 1.0           # × REPORT_WEIGHT
RECENT_REPORT_CATEGORY_WEIGHT = {
    "poor_lighting": 1.0, "few_people": 1.0, "harassment_experienced": 1.0,
    "sidewalk_problem": 1.0, "winter_conditions": 1.0, "other": 1.0,
}
# Trip-only areas to avoid ("Reroute around it"): nearby streets cost more, but aren't forbidden.
MAX_AVOID_AREAS = 5
AVOID_AREA_FACTOR = 5.0

# Personal places to avoid, exposed through /config.
AVOID_RADIUS_M = 200.0
AVOID_MARGIN_M = 1.0
AVOID_CLEARANCE_M = AVOID_RADIUS_M + AVOID_MARGIN_M
MAX_AVOID_PLACES = 20

INDOOR_HIGHWAYS = ("corridor",)
LOCKED_INDOOR_FACTOR = 1000.0

# Spoken requests (Gemini): off unless GEMINI_API_KEY is set; caps bound the cost and reset on restart.
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY") or None
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
ASK_MAX_CHARS = 200
ASK_MAX_SECONDS = 15
ASK_MAX_AUDIO_BYTES = 1_000_000
ASK_PER_DEVICE_PER_HOUR = 20
ASK_PER_DAY = int(os.environ.get("ASK_PER_DAY", "500"))
ASK_TIMEOUT_S = 25.0

PERSONAL_MULTIPLIER_FLOOR = 0.5  # floor for the future per-user cost multiplier

REPORT_CATEGORIES = [
    ("poor_lighting", "Poor lighting"),
    ("few_people", "Few people around"),
    ("harassment_experienced", "Harassment experienced"),
    ("sidewalk_problem", "Sidewalk blocked or missing"),
    ("winter_conditions", "Snow or ice"),
    ("other", "Other"),
]
assert set(RECENT_REPORT_CATEGORY_WEIGHT) == {k for k, _ in REPORT_CATEGORIES}


@dataclass(frozen=True)
class Thresholds:
    """Explainable starting rules; tune from the user study."""

    lit_radius_m: float = 25.0             # a light pole lights the street this far around it
    lamp_sample_step_m: float = 5.0
    lit_class_min: float = 0.7             # lit fraction ≥ this → "lit"
    partial_class_min: float = 0.2         # ≥ this → "partial", else "none"
    business_buffer_m: float = 30.0
    business_saturation_per_100m: float = 2.0   # open businesses per 100 m for penalty 0
    help_near_m: float = 250.0
    help_far_m: float = 1000.0
    bar_buffer_m: float = 50.0
    bar_saturation: float = 2.0            # active bars (weighted) for penalty 1
    bar_window_start_h: int = 21           # late-night window, local time
    bar_window_end_h: int = 3
    report_buffer_m: float = 15.0


THRESHOLDS = Thresholds()

BUSINESS_AMENITIES = {
    "restaurant", "cafe", "fast_food", "pub", "ice_cream", "pharmacy", "fuel", "cinema",
    "theatre", "library", "community_centre", "food_court", "bank", "post_office",
    "arts_centre", "marketplace", "clinic", "bureau_de_change",
}
BAR_AMENITIES = {"bar", "nightclub"}
HELP_AMENITIES = {"police", "hospital"}
# Police/hospital POIs that aren't places to go for help; dropped from routing and the map.
HELP_EXCLUDE = {
    "node/13952366774": "Precision Physiotherapy: a clinic mis-tagged as a hospital",
    "node/13952336283": "Westgate Dental Care: a clinic mis-tagged as a hospital",
    "node/6762937989": "Waterloo Region Collision Reporting Centre: for reporting collisions, not a staffed station",
}

"""Profile-provider boundary. A real provider supplies actual departure instants.

Only this demo provider shifts fictional schedules relative to the requested trip.
The matching algorithm never needs to know whether identities came from fixtures or accounts.
"""
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol

from .config import DEFAULT_WEIGHTS


@dataclass(frozen=True)
class BuddyCandidate:
    id: str
    name: str
    description: str
    start_area: str
    destination_area: str
    origin: tuple[float, float]
    destination: tuple[float, float]
    departure_time: datetime
    preferences: dict[str, float]

    def public(self, relative_to: datetime):
        minutes = (self.departure_time.astimezone(UTC) - relative_to.astimezone(UTC)).total_seconds() / 60
        return dict(id=self.id, name=self.name, description=self.description,
                    start_area=self.start_area, destination_area=self.destination_area,
                    departure_offset_min=round(minutes), preferences={**DEFAULT_WEIGHTS, **self.preferences})


class BuddyProvider(Protocol):
    def catalog(self) -> list[dict]: ...
    def candidates(self, requested_departure: datetime) -> list[BuddyCandidate]: ...


class DemoProfiles:
    def __init__(self, profiles):
        self.profiles = profiles

    def catalog(self):
        return [dict(id=p[0], name=p[1], description=p[2], start_area=p[3], destination_area=p[4],
                     departure_offset_min=p[7], preferences={**DEFAULT_WEIGHTS, **p[8]}) for p in self.profiles]

    def candidates(self, requested_departure):
        return [BuddyCandidate(id=p[0], name=p[1], description=p[2], start_area=p[3], destination_area=p[4],
                               origin=p[5], destination=p[6], preferences=p[8],
                               departure_time=requested_departure.astimezone(UTC) + timedelta(minutes=p[7]))
                for p in self.profiles]

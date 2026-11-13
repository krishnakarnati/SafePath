"""In-memory buddy demo. Identities are replaceable; all distances come from the walk graph.

No peer endpoints or geometry leave this module before mutual consent. Sessions expire,
are bounded, and require an unguessable bearer capability. Nothing is persisted.
"""
from __future__ import annotations

from datetime import UTC, timedelta
from secrets import token_urlsafe
from threading import RLock
from time import monotonic

import numpy as np
from fastapi import APIRouter, HTTPException
from pydantic import AwareDatetime, BaseModel, Field

from . import router
from .buddy_profiles import BuddyCandidate, BuddyProvider, DemoProfiles
from .config import DEFAULT_WEIGHTS, MAX_AVOID_PLACES, MAX_SNAP_DISTANCE_M


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class Search(BaseModel):
    origin: Point
    destination: Point
    departure_time: AwareDatetime
    weights: dict[str, float] = Field(default_factory=dict)
    avoid_places: list[Point] = Field(default_factory=list, max_length=MAX_AVOID_PLACES)


class Action(BaseModel):
    token: str = Field(max_length=100)
    profile_id: str
    action: str


# Coordinates stay server-side. Outdoor meeting points are public, not private entrances.
MEETINGS = [
    ('Waterloo Public Square', (43.4643, -80.5204)),
    ('University Avenue plaza public sidewalk', (43.4725, -80.537)),
    ('Davis Centre outdoor entrance', (43.4728, -80.5421)),
    ('Laurier campus outdoor entrance', (43.4738, -80.5275)),
    ('Kitchener City Hall outdoor square', (43.451, -80.4925)),
]
PROFILES = [
    ('maya', 'Maya Chen', 'Waterloo · Biology student', 'UW campus', 'Uptown Waterloo', (43.4739, -80.5443), (43.4643, -80.5204), 0, {'lighting': 3, 'businesses': 2}),
    ('owen', 'Owen Patel', 'Waterloo · Engineering student', 'UW campus', 'Uptown Waterloo', (43.4728, -80.5421), (43.465, -80.521), 4, {'lighting': 2, 'businesses': 1}),
    ('sofia', 'Sofia Martinez', 'Laurier · Arts student', 'Laurier campus', 'Uptown Waterloo', (43.4738, -80.5275), (43.4643, -80.5204), -4, {'lighting': 3, 'bars': 3}),
    ('noah', 'Noah Brooks', 'Conestoga · Design student', 'Downtown Kitchener', 'City Hall area', (43.4538, -80.4846), (43.451, -80.4925), 10, {'businesses': 3}),
    ('aisha', 'Aisha Rahman', 'Waterloo · Mathematics student', 'UW campus', 'Laurier campus', (43.4728, -80.5421), (43.4738, -80.5275), 28, {'lighting': 3}),
    ('ethan', 'Ethan Park', 'Laurier · Business student', 'Uptown Waterloo', 'UW campus', (43.4643, -80.5204), (43.4728, -80.5421), 0, {'lighting': 2}),
]


def advance(when, seconds):
    return (when.astimezone(UTC) + timedelta(seconds=float(seconds))).astimezone(when.tzinfo)


def directed_keys(route):
    return [(s['id'], tuple(s['coords'][0]), tuple(s['coords'][-1])) for s in route['segments']]


def common_run(a, b):
    """Longest contiguous, same-direction overlap, weighted by real segment metres."""
    positions = {}
    for j, key in enumerate(directed_keys(b)):
        positions.setdefault(key, []).append(j)
    previous, best = {}, (0.0, 0, 0)
    for i, key in enumerate(directed_keys(a)):
        current = {}
        for j in positions.get(key, []):
            distance, start = previous.get(j - 1, (0.0, i))
            current[j] = (distance + a['segments'][i]['length_m'], start)
            if current[j][0] > best[0]:
                best = (current[j][0], start, i + 1)
        previous = current
    return best


class BuddyService:
    def __init__(self, store, profiles=None, meetings=None, provider: BuddyProvider | None = None):
        self.store, self.sessions, self.lock = store, {}, RLock()
        # Inject a future authenticated profile provider without changing the matcher.
        self.provider = provider or DemoProfiles(PROFILES if profiles is None else profiles)
        self.meetings = MEETINGS if meetings is None else meetings

    def walk(self, start, end, when, weights, avoid):
        try:
            src, start_distance = self.store.snap(*start)
            dst, end_distance = self.store.snap(*end)
        except ValueError as exc:
            raise router.OutsideStudyArea('This place is outside the walking network.') from exc
        if max(start_distance, end_distance) > MAX_SNAP_DISTANCE_M:
            raise router.OutsideStudyArea('This place is outside the walking network.')
        if src == dst:
            return dict(distance_m=0, duration_s=0, geometry=[[float(self.store.node_lng[src]), float(self.store.node_lat[src])]], segments=[])
        result = router.plan(self.store, start, end, when, weights, avoid_places=avoid)
        route = next((r for r in result['routes'] if r['kind'] == 'comfort'), None)
        if route is None:
            raise router.OutsideStudyArea('No shared route respects the excluded places.')
        return route

    def calculate(self, trip, profile: BuddyCandidate, baseline):
        start, end = (trip.origin.lat, trip.origin.lng), (trip.destination.lat, trip.destination.lng)
        avoid = [(p.lat, p.lng) for p in trip.avoid_places]
        peer_time = profile.departure_time
        delta = abs((peer_time.astimezone(UTC) - trip.departure_time.astimezone(UTC)).total_seconds())
        if delta > 1200:
            return None, 'Departure times are more than 20 minutes apart.'
        xy = self.store.node_xy
        proximity = float(np.linalg.norm(xy[self.store.snap(*start)[0]] - xy[self.store.snap(*profile.origin)[0]]))
        if proximity > 2500:
            return None, 'Starting areas are more than 2.5 km apart.'
        peer = self.walk(profile.origin, profile.destination, peer_time, profile.preferences, [])
        distance, first, last = common_run(baseline, peer)
        if distance < 200:
            return None, 'Less than 200 m of shared walking in the same direction.'
        exit_coord = baseline['segments'][last - 1]['coords'][-1]
        exit_point = (exit_coord[1], exit_coord[0])
        entry = baseline['segments'][first]['coords'][0]
        # Prefer a public meeting point near the beginning of the genuine overlap.
        points = sorted(self.meetings, key=lambda m: (m[1][0] - entry[1]) ** 2 + ((m[1][1] - entry[0]) * .73) ** 2)
        for name, meeting in points[:3]:
            try:
                approach = self.walk(start, meeting, trip.departure_time, trip.weights, avoid)
                peer_approach = self.walk(profile.origin, meeting, peer_time, profile.preferences, avoid)
                arrival = advance(trip.departure_time, approach['duration_s'])
                peer_arrival = advance(peer_time, peer_approach['duration_s'])
                shared_time = max(arrival, peer_arrival, key=lambda t: t.timestamp())
                waiting = abs((arrival.astimezone(UTC) - peer_arrival.astimezone(UTC)).total_seconds())
                combined = {k: max(trip.weights.get(k, v), profile.preferences.get(k, v)) for k, v in DEFAULT_WEIGHTS.items()}
                shared = self.walk(meeting, exit_point, shared_time, combined, avoid)
                finish_time = advance(shared_time, shared['duration_s'])
                finish = self.walk(exit_point, end, finish_time, trip.weights, avoid)
                peer_finish = self.walk(exit_point, profile.destination, finish_time, profile.preferences, avoid)
                detour = max(0, approach['duration_s'] + shared['duration_s'] + finish['duration_s'] - baseline['duration_s'])
                peer_detour = max(0, peer_approach['duration_s'] + shared['duration_s'] + peer_finish['duration_s'] - peer['duration_s'])
                if max(detour, peer_detour, waiting) > 900 or shared['distance_m'] < 200:
                    continue
                overlap = min(1, distance / max(1, min(baseline['distance_m'], peer['distance_m'])))
                preference = 1 - sum(abs(trip.weights.get(k, v) - profile.preferences.get(k, v)) for k, v in DEFAULT_WEIGHTS.items()) / (3 * len(DEFAULT_WEIGHTS))
                score = round(100 * (.45 * overlap + .25 * (1 - delta / 1200) + .15 * (1 - proximity / 2500) + .10 * (1 - max(detour, peer_detour) / 900) + .05 * preference))
                total_walk = approach['distance_m'] + shared['distance_m'] + finish['distance_m']
                shared_walk_percent = round(100 * shared['distance_m'] / total_walk, 1)
                metrics = dict(score=score, shared_distance_m=shared['distance_m'],
                               shared_walk_percent=shared_walk_percent, detour_s=detour, wait_s=round(waiting))
                plan = dict(meeting=dict(name=name, lat=meeting[0], lng=meeting[1]), departure_time=shared_time.isoformat(),
                            geometry=shared['geometry'], approach=approach['geometry'], finish=finish['geometry'], **metrics)
                return (metrics, plan), None
            except router.OutsideStudyArea:
                continue
        return None, 'No public meeting point keeps both detours and waiting under 15 minutes.'

    def search(self, trip):
        if any(k not in DEFAULT_WEIGHTS or not np.isfinite(v) or not 0 <= v <= 3 for k, v in trip.weights.items()):
            raise HTTPException(422, 'Comfort weights must be between 0 and 3.')
        try:
            baseline = self.walk((trip.origin.lat, trip.origin.lng), (trip.destination.lat, trip.destination.lng), trip.departure_time, trip.weights,
                                 [(p.lat, p.lng) for p in trip.avoid_places])
        except router.OutsideStudyArea as exc:
            raise HTTPException(422, str(exc)) from exc
        cards, plans = [], {}
        for profile in self.provider.candidates(trip.departure_time):
            public = profile.public(trip.departure_time)
            try:
                result, reason = self.calculate(trip, profile, baseline)
            except router.OutsideStudyArea:
                result, reason = None, 'Walking data is unavailable for this trip.'
            card = {**public, 'status': 'available', 'metrics': result[0] if result else None, 'reason': reason}
            cards.append(card)
            if result:
                plans[profile.id] = result[1]
        cards.sort(key=lambda c: (c['metrics'] or {}).get('score', -1), reverse=True)
        if plans:
            cards[0]['status'] = 'incoming'  # fictional peer has already expressed interest
        with self.lock:
            now = monotonic()
            self.sessions = {k: v for k, v in self.sessions.items() if v['expires'] > now}
            if len(self.sessions) >= 128:
                del self.sessions[next(iter(self.sessions))]
            token = token_urlsafe(32)
            self.sessions[token] = dict(expires=now + 1800, cards=cards, plans=plans)
            return self.snapshot(token)

    def snapshot(self, token):
        session = self.sessions.get(token)
        if session is None or session['expires'] <= monotonic():
            self.sessions.pop(token, None)
            raise HTTPException(410, 'Demo session expired. Find buddies again.')
        matched = next((c for c in session['cards'] if c['status'] == 'matched'), None)
        return dict(token=token, profiles=session['cards'], shared=session['plans'][matched['id']] if matched else None)

    def action(self, req):
        with self.lock:
            self.snapshot(req.token)
            session = self.sessions[req.token]
            card = next((c for c in session['cards'] if c['id'] == req.profile_id), None)
            transitions = {'send': ('available', 'pending'), 'accept': ('incoming', 'matched'),
                           'decline': ('incoming', 'declined'), 'simulate_accept': ('pending', 'matched'),
                           'simulate_decline': ('pending', 'declined'), 'cancel': ('pending matched', 'cancelled'), 'end': ('matched', 'ended')}
            transition = transitions.get(req.action)
            if not card or not card['metrics'] or not transition or card['status'] not in transition[0].split():
                raise HTTPException(409, 'This request is no longer available.')
            if req.action in ('send', 'accept') and any(c['status'] in ('pending', 'matched') for c in session['cards']):
                raise HTTPException(409, 'Cancel or end your current buddy request first.')
            card['status'] = transition[1]
            return self.snapshot(req.token)


def create_router(service, before_search=None):
    api = APIRouter(prefix='/buddy', tags=['Buddy demo'])

    @api.get('/demo')
    def demo():
        return dict(profiles=service().provider.catalog(), simulated=True)

    @api.post('/search')
    def search(trip: Search):
        if before_search is not None:
            before_search()
        return service().search(trip)

    @api.post('/action')
    def action(req: Action):
        return service().action(req)

    return api

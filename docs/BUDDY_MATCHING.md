# SafePath Buddy Matching demo

Open the person icon → **Buddy Matching**. Google sign-in is optional. The backend must be
running with its built feature store, even when the main planner uses `VITE_USE_MOCK=true`.
No download, database migration, Supabase configuration or account is needed for the demo.

The panel copies your planner's endpoints when opened, leaving missing locations empty. Its
two autocomplete fields use Google Places and can be edited independently of the left-hand
directions. The six fictional students appear immediately after the
catalog loads, followed by computed metrics. Their departures are offsets from your chosen
Toronto departure time; these are demonstration schedules, not live availability.

The first compatible student has a simulated incoming request. Accept or decline it, or send
another student a request and use **Accept request** or **Decline request** to control the
simulated response. The UI omits demo explanations; identities and responses remain simulated.
Only one pending
request or match can be active. Confirmed matches reveal the outdoor meeting point. Profile
descriptions show the percentage of your planned walk shared with the buddy. Buddy Matching
does not draw additional navigation lines or change the main map camera.
Cancel, end, edit the trip, or close the panel to clear the match. Closing/reloading loses
the local demo session. Changing comfort preferences or exclusions restarts the matching panel.

## Real routing and scoring

`backend/safepath/buddy.py` calls the existing `router.plan` and uses its comfort alternative.
It never substitutes a fastest route when personal exclusions make comfort routing unavailable.
Compatibility starts from the longest contiguous run of identical street segments traversed in
the same direction. Crossing, nearby parallel streets, disconnected overlaps and reverse trips
do not qualify. Candidate gates:

- At least 200 m of same-direction common walking.
- Departures within 20 minutes; starting nodes within 2.5 km in the graph's metric projection.
- An outdoor public meeting point from the curated list near the beginning of the overlap.
- Actual shared walking of at least 200 m, each person's extra walking at most 15 minutes,
  and their difference in arrival times at the meeting point at most 15 minutes.

Each proposed meeting is evaluated with real approach, shared and finish routes for both
walkers. Shared routing takes the stronger preference for each comfort factor and respects
the requesting user's exclusions. Each leg departs when the previous leg actually ends;
meeting departure is the later arrival. Elapsed arithmetic uses UTC across daylight-saving
transitions. Detour is extra **walking time**, with waiting reported separately.

`shared_walk_percent` is shared route distance divided by the requesting walker's total
matched walking distance (approach + shared section + finish), multiplied by 100 and rounded
to one decimal place. It is separate from the compatibility score and excludes waiting time.

The compatibility score (0–100) weights shared baseline fraction 45%, departure closeness
25%, starting proximity 15%, low maximum detour 10%, and comfort preference similarity 5%.
These metrics are calculated, never stored in profile fixtures. No suitable public meeting
point means no compatible match, rather than an invented route or private meeting location.

## Transport, privacy and replacement points

- `GET /buddy/demo`: public fictional identity, broad start/destination areas, departure offsets,
  preferences. No exact endpoints or geometry.
- `POST /buddy/search`: `origin`, `destination`, timezone-aware `departure_time`, `weights`,
  `avoid_places`. Returns `token`, public profiles/status/metrics, and `shared: null`.
- `POST /buddy/action`: `token`, `profile_id`, `action`. Actions: `send`, `accept`, `decline`,
  `simulate_accept`, `simulate_decline`, `cancel`, `end`. Shared geometry and the public meeting
  point appear only in a mutually confirmed `matched` response. Peer endpoints remain private.

The token is a random bearer capability, sent in JSON rather than URLs. Keep it private.
Sessions are held only in this backend process, expire after 30 minutes, and are bounded to
128 entries with lazy eviction. Invalid/expired tokens return 410; invalid transitions return
409. User trip coordinates and Google place labels are not written to disk or browser storage
by this feature. Exact peer endpoints exist only in the server-side fictional profile provider.

`buddy_profiles.py` defines a `BuddyProvider` protocol and typed `BuddyCandidate` trips with
actual departure instants. Only `DemoProfiles` shifts schedules relative to the requested time;
an authenticated provider can supply fixed user trips without changing the matcher.
`BuddyService` accepts an injected provider and meeting points; its matching calculations are
independent of React and Google authentication. `frontend/src/buddy/client.ts` defines the
`BuddyGateway` interface; the panel accepts a replacement gateway for tests or a future account
transport. A production release needs authenticated identity/consent, a persistent shared session
repository, notifications, abuse controls and verified meeting-point data. The current
process-local repository requires one backend worker; restarts discard its sessions.

Tests cover real graph overlap/detours, opposite directions, time gates, exclusions, DST,
private pre-consent responses, invalid/expired sessions, API validation, menu interaction,
request outcomes, route viewing/cancellation and stale searches after trip edits.

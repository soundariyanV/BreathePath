from math import cos, radians, sin
import asyncio
from .calories import met_for
from .geometry import distance
from .models import Point

PACE = {"cycling": 3.5, "running": 6.0, "jogging": 7.5, "walking": 12.0}
THEMES = {
    "cycling": ["Green Escape", "Beast Mode", "Hidden Gems"],
    "running": ["Clean Air 5K", "Sunrise Runner", "Endurance Explorer", "Hill Runner"],
    "jogging": ["Calorie Hunter", "Green Trail Explorer", "Morning Momentum"],
    "walking": ["Park Explorer", "Daily Distance Challenge", "Mindful Walk"],
}


async def loops(client, key, start, req, maximum, goals):
    from .routing import compute
    pace = req.pace or PACE[req.activity]
    duration = goals.target_minutes or goals.max_minutes
    if duration is not None and goals.max_minutes is not None:
        duration = min(duration, goals.max_minutes)
    if duration is not None:
        target = duration / pace
    elif goals.target_km:
        target = goals.target_km
    elif goals.min_calories:
        met = met_for(req.activity, 60 / pace / 1.609344)
        active_per_km = (met - 1) * 3.5 * req.weight_kg / 200 * pace
        target = goals.min_calories / active_per_km
    else:
        target = 5
    radius = min(32, max(.08, target / 4.8))

    # Coordinates are waypoint proposals. Navigation geometry always comes from Google.
    async def candidate(bearing, radius):
        via = []
        for deg in [bearing, bearing + 75]:
            lat = max(-89.99, min(89.99, start.lat + radius * cos(radians(deg)) / 111.32))
            east = radius * sin(radians(deg)) / (111.32 * max(.05, abs(cos(radians(start.lat)))))
            via.append(Point(lat=lat, lng=(start.lng + east + 180) % 360 - 180))
        return await compute(client, key, start, start, maximum, via, req.activity, req.pace)

    bearings = [(base + 47 * req.variant) % 360 for base in (35, 200)]
    groups = await asyncio.gather(*(candidate(b, radius) for b in bearings), return_exceptions=True)
    if all(isinstance(group, Exception) for group in groups):
        raise groups[0]
    routes = []
    def accept(group):
        if isinstance(group, Exception):
            return
        for r in group:
            if distance(r.geometry[0], r.geometry[-1]) > 100 or distance(r.geometry[0], start) > 250:
                continue
            if any(r.geometry == old.geometry for old in routes):
                continue
            r.id = f"route-{len(routes) + 1}"
            if not r.name or "route 1" in r.name.lower():
                r.name = f"Workout loop {len(routes) + 1}"
            routes.append(r)
    for group in groups:
        accept(group)
    # Refine using the provider's actual distance or duration, whichever drove discovery.
    def measured(route):
        return route.metrics.minutes if duration is not None else route.metrics.km

    desired = duration if duration is not None else target
    if routes and all(
        abs(measured(r) - desired) > .1 * desired
        or (goals.max_minutes is not None and r.metrics.minutes > goals.max_minutes)
        for r in routes
    ):
        best = min(routes, key=lambda r: abs(measured(r) - desired))
        bearing = next((b for b, group in zip(bearings, groups) if isinstance(group, list) and best in group), bearings[0])
        if desired == goals.max_minutes:
            desired *= .95
        retry = await asyncio.gather(candidate(bearing, radius * min(2, max(.45, desired / measured(best)))), return_exceptions=True)
        accept(retry[0])
    return routes

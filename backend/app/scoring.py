from math import ceil
from .adventure import environmental_block
from .models import Goals, Ranking

# Columns: concentration-time, mean US AQI, duration, energy, ascent, weather.
WEIGHTS = {
    "balanced": (.28, .13, .32, .12, .10, .05),
    "cleanest": (.57, .25, .08, .03, .03, .04),
    "fastest": (.04, .01, .86, .03, .03, .03),
    "fitness": (.05, .02, .05, .81, .03, .04),
}


def penalties(route, goals):
    m = route.metrics
    misses = []
    if goals.target_km and abs(m.km - goals.target_km) > goals.target_km * .1:
        misses.append(f"Accept {m.km:.1f} km (distance target ±10%)")
    if goals.target_minutes and abs(m.minutes - goals.target_minutes) > goals.target_minutes * .1:
        misses.append(f"{m.minutes:.1f} minutes is outside your {goals.target_minutes:g}-minute target (±10%)")
    if goals.max_minutes is not None and m.minutes > goals.max_minutes:
        misses.append(f"Requires {ceil(m.minutes * 10) / 10:.1f} minutes (your limit is {goals.max_minutes:g} minutes)")
    if goals.min_calories is not None and m.active < goals.min_calories:
        misses.append(f"Lower the calorie minimum to {int(m.active)} kcal")
    if goals.max_aqi is not None:
        if m.peak_aqi is None or m.aqi_coverage < .999:
            misses.append("Full US AQI coverage is needed to verify the limit")
        elif m.peak_aqi > goals.max_aqi:
            misses.append(f"Allow a peak US AQI of {ceil(m.peak_aqi)}")
    if goals.max_gain is not None:
        if m.gain is None:
            misses.append("Elevation data is needed to verify the climb limit")
        elif m.gain > goals.max_gain:
            misses.append(f"Allow at least {ceil(m.gain)} m of ascent")
    if route.geometry and (route.activity in ("running", "jogging") or goals.priority == "fitness"):
        reason = environmental_block(route, require_coverage=False)
        if reason:
            misses.append(f"{reason} Choose a lower-intensity workout or reassess conditions later")
    return misses


def normalize(values):
    known = [v for v in values if v is not None]
    if not known:
        return [.5] * len(values)
    low, high = min(known), max(known)
    return [1.0 if v is None else (v - low) / (high - low) if high > low else 0.0 for v in values]


def rank(routes, goals: Goals):
    def costs(r):
        m = r.metrics
        weather = [w.rain / 5 + w.wind / 50 for w in r.weather if w.rain is not None and w.wind is not None]
        return [
            m.exposure if m.pm_coverage >= .999 else None,
            m.aqi if m.aqi_coverage >= .999 else None,
            m.minutes, -m.active, m.gain,
            max(weather) if weather else None,
        ]

    rows = [costs(r) for r in routes]
    columns = [normalize(column) for column in zip(*rows)]
    for r in routes:
        r.unmet = penalties(r, goals)
        r.tags = []
    eligible = [i for i, r in enumerate(routes) if not r.unmet]
    for priority, weights in WEIGHTS.items():
        scores = []
        for r, values in zip(routes, zip(*columns)):
            adjusted = list(values)
            if goals.prefer_hills and r.metrics.gain is not None:
                adjusted[4] = 1 - adjusted[4]
            score = 1 - sum(a * b for a, b in zip(adjusted, weights))
            if goals.prefer_parks:
                named = any(s in r.name.lower() for s in ("park", "trail", "greenway"))
                score = .92 * score + .08 * named
            scores.append(max(0., min(1., score)))
        if priority == goals.priority:
            for r, score in zip(routes, scores):
                r.score = score
        if priority == "balanced" and eligible:
            winner = max(eligible, key=scores.__getitem__)
        elif priority == "cleanest":
            observed = [i for i in eligible if rows[i][0] is not None and rows[i][1] is not None]
            if not observed:
                continue
            winner = max(observed, key=scores.__getitem__)
        elif eligible:
            column = 2 if priority == "fastest" else 3
            winner = min(eligible, key=lambda i: rows[i][column])
        else:
            continue
        routes[winner].tags.append(priority)

    def time_miss(route):
        minutes = route.metrics.minutes
        deviation = 0.0
        if goals.target_minutes is not None:
            deviation = max(0.0, abs(minutes - goals.target_minutes) - .1 * goals.target_minutes)
        if goals.max_minutes is not None:
            deviation += max(0.0, minutes - goals.max_minutes)
        return deviation

    best = min(routes, key=lambda r: (len(r.unmet), time_miss(r), -r.score))
    if best.unmet:
        explanation = "No route meets every constraint. " + ". ".join(best.unmet) + "."
    else:
        explanation = f"{best.name} ranks first for your {goals.priority} priority."
        fastest = min(routes, key=lambda r: r.metrics.minutes)
        if best.metrics.minutes - fastest.metrics.minutes >= .5:
            explanation += f" Allow {best.metrics.minutes - fastest.metrics.minutes:.0f} extra minutes over the fastest option."
        elif all(r.metrics.aqi_coverage >= .999 and r.metrics.aqi is not None for r in routes):
            clean = min(routes, key=lambda r: r.metrics.aqi)
            if best.metrics.aqi - clean.metrics.aqi >= 1:
                explanation += f" Its mean US AQI is {best.metrics.aqi - clean.metrics.aqi:.0f} points higher than {clean.name}."
        if goals.priority == "cleanest" and not any("cleanest" in r.tags for r in routes):
            explanation += " Air coverage is incomplete, so the cleanest route cannot be established."
    return Ranking(recommended=best.id if not best.unmet else None, closest=best.id, explanation=explanation, goals=goals)

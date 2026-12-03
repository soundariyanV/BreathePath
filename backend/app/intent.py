"""Conservative local interpretation, also used ahead of agent route discovery."""
import re
from .models import Goals, PlanRequest

DISTANCE = re.compile(r"\b(\d+(?:\.\d+)?)\s*[- ]?\s*k(?:m|ilomet(?:er|re)s?)?\b", re.I)
DURATION = re.compile(r"\b(\d+(?:\.\d+)?)\s*[- ]?\s*min(?:ute)?s?\b", re.I)
ACTIVITIES = {
    "cycling": r"\b(?:bike|biking|cycle|cycling|bicycle)\b",
    "running": r"\b(?:run|running|runner)\b",
    "jogging": r"\b(?:jog|jogging|jogger)\b",
    "walking": r"\b(?:walk|walking|walker)\b",
}


def resolve_request(req: PlanRequest) -> PlanRequest:
    text = req.preferences.lower()
    requested = [mode for mode, pattern in ACTIVITIES.items() if re.search(pattern, text)]
    changes = {}
    if len(requested) == 1 and requested[0] != req.activity:
        changes.update(activity=requested[0], pace=None)
    if re.search(r"\b(?:circular|loop|round trip|round-trip|return to (?:the )?start)\b", text):
        changes["journey"] = "workout"
    elif req.destination is None and (DISTANCE.search(text) or DURATION.search(text) or re.search(r"\b(?:calories|kcal)\b", text)):
        changes["journey"] = "workout"
    return req.model_copy(update=changes)


def fallback_goals(req: PlanRequest) -> Goals:
    fields = req.model_dump(include=set(Goals.model_fields))
    text = req.preferences.lower()
    if not re.search(r"avoid hills?|flat|no hills?", text):
        fields["prefer_hills"] |= bool(re.search(r"\bhill(?:s|y)?\b", text))
    fields["prefer_parks"] |= bool(re.search(r"\b(?:parks?|trails?)\b", text))
    matches = {
        "target_km": DISTANCE.search(text),
        "min_calories": re.search(r"\b(\d+(?:\.\d+)?)\s*(?:active )?(?:kcal|calories)\b", text),
        "max_aqi": re.search(r"\baqi\s*(?:below|under|at most|<=)\s*(\d+)\b", text),
    }
    for match in DURATION.finditer(text):
        before = text[max(0, match.start()-22):match.start()]
        after = text[match.end():]
        has_cap = re.search(r"(?:within|under|less than|at most|max(?:imum)?|up to|no (?:more|longer) than)\s*$", before) or re.match(r"\s+max(?:imum)?\b", after)
        matches["max_minutes" if has_cap else "target_minutes"] = match
    for key, match in matches.items():
        if match and fields[key] is None:
            fields[key] = float(match[1])
    if fields["priority"] == "balanced":
        if re.search(r"clean|pollut|fresh air", text):
            fields["priority"] = "cleanest"
        elif re.search(r"fast|quick", text):
            fields["priority"] = "fastest"
        elif re.search(r"fitness|challenging|train|calorie hunter", text):
            fields["priority"] = "fitness"
    return Goals(**fields)

from math import ceil
from typing import Literal
from pydantic import Field
from .models import Model, Quest

from .activities import THEMES
Theme = Literal["Green Escape","Beast Mode","Hidden Gems","Clean Air 5K","Sunrise Runner","Endurance Explorer","Hill Runner","Calorie Hunter","Green Trail Explorer","Morning Momentum","Park Explorer","Daily Distance Challenge","Mindful Walk"]
class Direction(Model):
    route_id: str = Field(max_length=32)
    theme: Theme
    story: Literal["quiet","discovery","endurance"]
class Directions(Model):
    choices: list[Direction] = Field(min_length=1,max_length=5)

STORIES = {"quiet":"Follow the city at a quieter pace. Each checkpoint marks another stretch of your escape.",
           "discovery":"Explore the route in sections. Collect the trail coins and reach the discovery beacon.",
           "endurance":"Settle into your own rhythm. Build a steady workout from one checkpoint to the next."}

def environmental_block(route, require_coverage=True):
    samples = route.samples
    if any(s.aqi is not None and s.aqi > 100 for s in samples):
        return "Elevated air pollution along this route."
    for w in route.weather:
        if (w.temperature is not None and (w.temperature >= 32 or w.temperature <= -5)
                or w.wind is not None and w.wind >= 40 or w.rain is not None and w.rain >= 5
                or w.code in {45,48,56,57,66,67,71,73,75,77,82,85,86,95,96,99}):
            return "Forecast conditions exceed the workout reward limits."
    if require_coverage:
        if len(samples) < 2 or route.metrics.aqi_coverage < .999 or any(s.aqi is None or not s.time for s in samples):
            return "Incomplete air quality coverage."
        if len(route.weather) < 3 or any(None in (w.temperature,w.wind,w.rain,w.code,w.time) for w in route.weather):
            return "Incomplete route weather coverage."
    return None


def reward_block(r, live):
    if not live or not r.geometry:
        return "Quest preview. A live, evaluated route is required for tracking."
    if r.unmet:
        return "This route misses your planning constraints."
    return environmental_block(r)


def quests(routes,live,directions=()):
    by_id = {d.route_id:d for d in directions}
    out = []
    for r in routes:
        d = by_id.get(r.id)
        theme,story = ("Green Escape","quiet") if "cleanest" in r.tags else ("Beast Mode","endurance") if "fitness" in r.tags else ("Hidden Gems","discovery")
        if r.activity!="cycling":
            themes=THEMES[r.activity]
            index=(int(r.id.split("-")[-1])-1 if r.id.split("-")[-1].isdigit() else 0)%len(themes)
            theme=themes[index]
        if d and d.theme in THEMES[r.activity]: theme,story = d.theme,d.story
        if theme=="Clean Air 5K" and (abs(r.metrics.km-5)>.5 or "cleanest" not in r.tags): theme="Endurance Explorer"
        if theme=="Hill Runner" and (r.metrics.gain or 0)<50: theme="Endurance Explorer"
        count = min(10,max(2,ceil(r.metrics.km/(1 if r.activity=="cycling" else .6))))
        blocked = reward_block(r,live)
        out.append(Quest(route_id=r.id,title=theme,narrative=STORIES[story],checkpoints=count,eligible=not blocked,reason=blocked,
            xp=10*count+25+50,criteria=f"Visit all {count} checkpoints in order, including the quest beacon, then reach the finish. No time target."))
    return out

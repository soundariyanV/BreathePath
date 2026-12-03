from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

Address = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=250)]
Priority = Literal["balanced", "cleanest", "fastest", "fitness"]
Positive = Annotated[float, Field(gt=0)]
class Point(Model):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)

ActivityMode = Literal["cycling","running","jogging","walking"]

class Goals(Model):
    target_minutes: float | None = Field(None, gt=0, le=600)
    target_km: float | None = Field(None, ge=0.2, le=150)
    prefer_hills: bool = False
    prefer_parks: bool = False
    priority: Priority = "balanced"
    max_minutes: float | None = Field(None, gt=0, le=600)
    min_calories: float | None = Field(None, gt=0, le=5000)
    max_aqi: float | None = Field(None, ge=0, le=500)
    max_gain: float | None = Field(None, ge=0, le=10000)

class PlanRequest(Goals):
    variant: int = Field(0, ge=0, le=359, strict=True)
    activity: ActivityMode = "cycling"
    journey: Literal["destination","workout"] = "destination"
    pace: float | None = Field(None,ge=2,le=30)
    origin: Address | Point
    destination: Address | Point | None = None
    via: Address | None = None
    weight_kg: float = Field(70, ge=25, le=300)
    preferences: str = Field("", max_length=600)

class Sample(Model):
    lat: float | None = Field(None, ge=-90, le=90)
    lng: float | None = Field(None, ge=-180, le=180)
    km: float
    aqi: float | None = None
    pm25: float | None = None
    time: str | None = None
    elevation: float | None = None

class Weather(Model):
    place: str
    time: str | None = None
    temperature: float | None = None
    humidity: float | None = None
    rain: float | None = None
    wind: float | None = None
    direction: float | None = None
    code: int | None = None

class Metrics(Model):
    minutes: Positive
    km: Positive
    aqi: float | None = None
    pm25: float | None = None
    exposure: float | None = None
    aqi_coverage: float = 0
    peak_aqi: float | None = None
    pm_coverage: float = 0
    active: float = 0
    total: float = 0
    met: float = 0
    mph: float = 0
    gain: float | None = None

class Route(Model):
    activity: ActivityMode = "cycling"
    id: str = Field(max_length=32)
    name: str = Field(max_length=140)
    geometry: list[Point] = Field(default_factory=list, max_length=16000)
    samples: list[Sample] = Field(default_factory=list, max_length=20)
    metrics: Metrics
    weather: list[Weather] = Field(default_factory=list, max_length=3)
    warnings: list[str] = Field(default_factory=list)
    tags: list[Priority] = Field(default_factory=list)
    unmet: list[str] = Field(default_factory=list)
    score: float = 0

class Ranking(Model):
    recommended: str | None
    closest: str
    explanation: str
    goals: Goals

class Activity(Model):
    name: str
    status: Literal["done","partial","failed","cached"]
    ms: int

class Quest(Model):
    route_id: str
    title: str
    narrative: str
    criteria: str
    xp: int
    checkpoints: int
    eligible: bool
    reason: str | None = None

class Plan(Model):
    journey: Literal["destination", "workout"] = "destination"
    quests: list[Quest] = Field(default_factory=list)
    mode: Literal["demo","live"]
    engine: Literal["deterministic","bedrock"]
    routes: list[Route]
    ranking: Ranking
    activity: list[Activity]
    sources: list[str]
    limitations: list[str]
    evaluated_at: str
    region_label: str

class RecommendRequest(Goals):
    routes: list[Route] = Field(min_length=1, max_length=5)

class Recommendation(Model):
    routes: list[Route]
    ranking: Ranking
    activity: Activity

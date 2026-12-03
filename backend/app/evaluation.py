import asyncio
import os
from datetime import datetime, timedelta, timezone
from time import perf_counter
import httpx
from . import calories, demo, elevation, pollution, routing, weather
from .adventure import Directions, quests
from .models import Activity, Goals, Model, Plan, Weather
from .scoring import rank
from .intent import fallback_goals
from .open_meteo import OpenMeteo

class Empty(Model):
    pass

TOOL_MODELS = {k:Empty for k in ("get_cycling_routes","evaluate_air_quality","get_weather","get_elevation","calculate_calories","generate_alternative_route")}
TOOL_MODELS.update(get_cycling_routes=Goals,rank_routes=Goals,design_adventures=Directions)
METRIC_TOOLS = ["evaluate_air_quality","get_weather","get_elevation","calculate_calories"]

class Evaluation:
    def __init__(self,request,client:httpx.AsyncClient,synthetic:bool):
        self.req,self.client,self.demo = request,client,synthetic
        self.meteo = OpenMeteo(client)
        self.key = os.getenv("GOOGLE_MAPS_SERVER_KEY","")
        self.maximum = min(20,max(2,int(os.getenv("MAX_SAMPLE_POINTS","20"))))
        self.goals = fallback_goals(request)
        self.routes,self.activity,self.notes = [],[],[]
        self.done,self.cache = {},{}
        self.start_time = datetime.now(timezone.utc)
        self.city = "San Francisco" if synthetic else ""
        self.directions = []
        self.gate = asyncio.Semaphore(8)
        self.ranking = None
        self.start = self.end = self.country = None

    def apply_goals(self, model):
        # Preserve structured form values and locally recognized hard constraints.
        fields = self.goals.model_dump()
        for key, value in model.model_dump(exclude_unset=True, exclude_none=True).items():
            if fields[key] is None or (key=="priority" and fields[key]=="balanced"):
                fields[key] = value
            elif key in ("prefer_hills", "prefer_parks") and value:
                fields[key] = True
        self.goals = Goals(**fields)

    async def resource(self,key,func):
        if key not in self.cache:
            async def fetch():
                async with self.gate:
                    try: return await func()
                    except (httpx.HTTPError,KeyError,IndexError,TypeError,ValueError): return None
            self.cache[key] = asyncio.create_task(fetch())
        return await asyncio.shield(self.cache[key])

    async def close(self):
        tasks = set(self.cache.values())
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def call(self,name,args):
        start = perf_counter()
        status = "done"
        try:
            if name not in TOOL_MODELS: raise ValueError("Unknown tool")
            model = TOOL_MODELS[name].model_validate(args,strict=True)
            if name in self.done and name not in ("rank_routes","design_adventures"):
                status = "cached"
                return self.done[name]
            if name!="get_cycling_routes" and not self.routes: raise ValueError("Get bicycle routes first.")
            if name=="get_cycling_routes":
                self.apply_goals(model)
                if self.demo: self.routes = demo.routes(self.req)
                else:
                    if not self.key: raise RuntimeError("Google server key missing")
                    if self.req.journey=="workout":
                        from .activities import loops
                        self.start,self.country,self.city=await routing.geocode(self.client,self.key,self.req.origin)
                        self.routes=await loops(self.client,self.key,self.start,self.req,self.maximum,self.goals)
                    else:
                        a,b = await asyncio.gather(*(routing.geocode(self.client,self.key,v) for v in (self.req.origin,self.req.destination)))
                        self.start,self.country,self.city = a
                        self.end = b[0]
                        self.routes = await routing.compute(self.client,self.key,self.start,self.end,self.maximum,activity=self.req.activity,pace=self.req.pace)
                if not self.routes: raise ValueError("No activity-accessible route was returned for this trip.")
            elif name=="generate_alternative_route":
                if self.req.via and not self.demo and not any(t in self.done for t in METRIC_TOOLS):
                    via,_,_ = await routing.geocode(self.client,self.key,self.req.via)
                    extra = await routing.compute(self.client,self.key,self.start,self.end,self.maximum,via,self.req.activity,self.req.pace)
                    for r in extra[:1]:
                        if not any(r.geometry==old.geometry for old in self.routes):
                            r.id=f"route-{len(self.routes)+1}"
                            r.name=f"Via {self.req.via}"[:140]
                            self.routes.append(r)
            elif name in METRIC_TOOLS:
                complete = await asyncio.gather(*(self.metric(name,r) for r in self.routes))
                if not all(complete): status="partial"
            elif name=="rank_routes":
                if not all(t in self.done for t in METRIC_TOOLS): raise ValueError("Evaluate all metrics first.")
                self.apply_goals(model)
                self.ranking = rank(self.routes,self.goals)
            elif name=="design_adventures":
                if not self.ranking or any(d.route_id not in {r.id for r in self.routes} for d in model.choices):
                    raise ValueError("Rank the routes and use only evaluated route IDs.")
                self.directions = model.choices
            result = [{"id":r.id,"name":r.name,"activity":r.activity,"unmet":r.unmet,"tags":r.tags}
                      for r in self.routes]
            for item, route in zip(result,self.routes):
                # Only expose measurements which have actually been evaluated.
                metrics = route.metrics.model_dump()
                fields = {"minutes","km"}
                if "calculate_calories" in self.done or name=="calculate_calories":
                    fields.update(("active","total","mph","met"))
                if "evaluate_air_quality" in self.done or name=="evaluate_air_quality":
                    fields.update(("aqi","peak_aqi","pm25","exposure","aqi_coverage","pm_coverage"))
                if "get_elevation" in self.done or name=="get_elevation":
                    fields.add("gain")
                item["metrics"] = {k:v for k,v in metrics.items() if k in fields}
                if "get_weather" in self.done or name=="get_weather":
                    item["weather"] = [w.model_dump() for w in route.weather]

            self.done[name] = result
            return result
        except (Exception, asyncio.CancelledError):
            status = "failed"
            raise
        finally:
            self.activity.append(Activity(name=name[:60] if name in TOOL_MODELS else "unknown_tool",ms=round((perf_counter()-start)*1000),status=status))

    async def metric(self,name,r):
        if name=="calculate_calories":
            calories.calculate(r.metrics,self.req.weight_kg,self.req.activity)
            return True
        if name=="evaluate_air_quality":
            if not self.demo:
                async def air(p):
                    key=("air",round(p.lat,4),round(p.lng,4))
                    record=await self.resource(key,lambda:pollution.lookup(self.client,self.key,p,self.country)) if self.country else None
                    p.aqi,p.pm25,p.time=record or (None,None,None)
                await asyncio.gather(*(air(p) for p in r.samples))
            pollution.summarize(r)
            return min(r.metrics.pm_coverage,r.metrics.aqi_coverage)>.999
        if name=="get_elevation":
            if not self.demo:
                # Batch only uncached coordinates across all candidates in this evaluation.
                if "heights" not in self.cache:
                    async def load():
                        unique={(round(p.lat,5),round(p.lng,5)):p for route in self.routes for p in route.samples}
                        points=list(unique.values())
                        values=await self.resource("elevation-batch",lambda:elevation.fetch(self.meteo,points))
                        return dict(zip(unique,values or []))
                    self.cache["heights"]=asyncio.create_task(load())
                heights=await asyncio.shield(self.cache["heights"])
                for p in r.samples: p.elevation=heights.get((round(p.lat,5),round(p.lng,5)))
            r.metrics.gain=elevation.gain(r)
            return r.metrics.gain is not None
        if not self.demo:
            async def point_weather(p,place):
                key=("weather",round(p.lat,4),round(p.lng,4))
                data=await self.resource(key,lambda:weather.forecast(self.meteo,p))
                arrival=self.start_time+timedelta(minutes=r.metrics.minutes*p.km/r.metrics.km)
                try: return weather.at_hour(data,arrival,place)
                except (TypeError,KeyError,IndexError,ValueError): return Weather(place=place)
            r.weather=list(await asyncio.gather(*(point_weather(p,label) for p,label in zip(
                [r.samples[0],r.samples[len(r.samples)//2],r.samples[-1]],["Start","Midpoint","Finish"]))))
        return all(None not in (w.temperature,w.humidity,w.wind,w.direction,w.rain,w.code) for w in r.weather)

    async def finish(self,engine):
        if "get_cycling_routes" not in self.done: await self.call("get_cycling_routes",{})
        if self.req.via and "generate_alternative_route" not in self.done: await self.call("generate_alternative_route",{})
        await asyncio.gather(*(self.call(t,{}) for t in METRIC_TOOLS if t not in self.done))
        if self.ranking is None: await self.call("rank_routes",{})
        return Plan(journey=self.req.journey,mode="demo" if self.demo else "live",engine=engine,routes=self.routes,ranking=self.ranking,activity=self.activity,
            quests=quests(self.routes,not self.demo,self.directions),evaluated_at=self.start_time.isoformat(),region_label=self.city,
            sources=["Synthetic SF fixture • July 15, 2026"] if self.demo else ["Google Maps","Source: Includes air quality data from Google","Includes data from Google Maps","Weather and elevation: Open-Meteo (CC BY 4.0), Copernicus DEM GLO-90"],
            limitations=self.notes+["Air averages use covered segments at a constant estimated speed. Exposure is a concentration-time proxy, not inhaled dose.",
                "Park and trail preferences use available route descriptions. Pedestrian access follows Google WALK routing.",
                "Cleanest ranks estimated concentration-time exposure and mean US AQI. Only feasible routes with complete coverage can receive the cleanest label.",
                "Forecasts use the nearest hour at sampled locations. Elevation gain uses a smoothed, coarse terrain profile.",
                "Active kcal exclude resting energy. Adult Compendium MET estimates use average pace on level ground. No hill multiplier." ])

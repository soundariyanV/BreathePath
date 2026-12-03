import asyncio
from datetime import datetime, timezone
import json

import httpx
import pytest
from botocore.exceptions import ClientError

from app import activities, adventure, agent, bedrock, calories, elevation, geometry, pollution, routing, weather
from app.evaluation import Evaluation
from app.intent import fallback_goals, resolve_request
from app.models import Goals, Metrics, PlanRequest, Point, Route, Sample, Weather
from app.scoring import rank

ORIGIN = Point(lat=38.5, lng=-120.2)
DEST = Point(lat=43.252, lng=-126.453)
ENCODED = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
STAMP = "2026-12-03T00:00:00+00:00"


def route(id="route-1", km=5., minutes=30., concentration=8., aqi=40., activity="cycling"):
    sample_list = [Sample(lat=point.lat,lng=point.lng,km=dist,aqi=aqi,pm25=concentration,time=STAMP,elevation=height)
                   for point,dist,height in [(ORIGIN,0.,10.),(DEST,km,16.)]]
    forecasts=[Weather(place=place,time=STAMP,temperature=16.,humidity=65.,rain=0.,wind=10.,direction=270.,code=1)
               for place in ["Start","Midpoint","Finish"]]
    r=Route(id=id,name=id,activity=activity,geometry=[ORIGIN,DEST],samples=sample_list,weather=forecasts,
            metrics=Metrics(km=km,minutes=minutes,gain=6))
    calories.calculate(r.metrics,70,activity)
    pollution.summarize(r)
    return r


@pytest.mark.parametrize("mph,met", [(9.9,4),(10,6.8),(12,8),(14,10),(16,12),(20,12),(20.5,16.8)])
def test_cycle_cutoffs_and_energy(mph,met):
    m=Metrics(km=mph*1.609344,minutes=60)
    calories.calculate(m,70)
    assert m.met==met
    assert m.active==pytest.approx((met-1)*3.5*70/200*60)
    assert m.total==pytest.approx(met*3.5*70/200*60)


@pytest.mark.parametrize("mode,mph,met",[("running",6.0,9.3),("jogging",4.55,7.8),("walking",3.0,3.8)])
def test_activity_specific_energy(mode,mph,met):
    m=Metrics(km=mph*1.609344,minutes=60)
    calories.calculate(m,80,mode)
    assert m.met==met
    assert m.total>m.active>0


def test_polyline_sampling_by_distance_and_cap():
    path=geometry.decode(ENCODED)
    assert path==[ORIGIN,Point(lat=40.7,lng=-120.95),DEST]
    points=geometry.sample(path,800,8)
    assert len(points)==8 and points[0].km==0 and points[-1].km==800
    assert points[-1].lat==pytest.approx(DEST.lat)
    # A very short edge should not consume half the sample locations.
    uneven=[Point(lat=0,lng=v) for v in [0,.00001,.02]]
    samples=geometry.sample(uneven,2.2,20)
    assert len(samples)==6
    assert samples[1].lng==pytest.approx(.004)
    assert len(geometry.sample(path,800,999))==20
    with pytest.raises(ValueError):geometry.decode(ENCODED[:-1])
    with pytest.raises(ValueError):geometry.sample([ORIGIN,ORIGIN],0)


def test_exposure_weighting_missing_and_zero():
    r=route(minutes=40,km=4)
    r.samples=[Sample(km=0,aqi=10,pm25=2),Sample(km=1,aqi=30,pm25=4),Sample(km=4,aqi=50,pm25=8)]
    pollution.summarize(r)
    assert r.metrics.aqi==35 and r.metrics.exposure==210 and r.metrics.peak_aqi==50
    r.samples[-1].pm25=None
    pollution.summarize(r)
    assert r.metrics.pm_coverage==.25 and r.metrics.pm25==3 and r.metrics.exposure==30
    r.samples[1].pm25=None
    pollution.summarize(r)
    assert r.metrics.pm25 is None and r.metrics.exposure is None and r.metrics.pm_coverage==0
    r.samples[0].aqi=r.samples[1].aqi=r.samples[-1].aqi=0
    pollution.summarize(r)
    assert r.metrics.aqi==0 and r.metrics.aqi_coverage==1


def test_constraints_precede_normalized_scoring():
    fast=route(minutes=12,concentration=22,aqi=65)
    clean=route("route-2",minutes=27,concentration=4,aqi=20)
    result=rank([fast,clean],Goals(priority="cleanest",max_minutes=15))
    assert result.recommended==fast.id and clean.unmet
    assert not clean.tags and all(0<=r.score<=1 for r in [fast,clean])
    result=rank([fast,clean],Goals(priority="cleanest"))
    assert result.recommended==clean.id and "cleanest" in clean.tags and "fastest" in fast.tags
    result=rank([fast,clean],Goals(min_calories=5000))
    assert result.recommended is None and "No route" in result.explanation


def test_missing_air_never_claims_cleanest_or_met_cap():
    a=route(minutes=50)
    b=route("route-2",minutes=10)
    for r in (a,b):
        for p in r.samples:p.aqi=p.pm25=None
        pollution.summarize(r)
        r.score=42
    result=rank([a,b],Goals(priority="cleanest"))
    assert result.recommended==b.id and "incomplete" in result.explanation
    assert "cleanest" not in b.tags and a.score<1
    assert rank([a,b],Goals(max_aqi=90)).recommended is None


def test_targets_and_hazards():
    r=route(activity="running")
    assert rank([r],Goals(target_km=10,target_minutes=15)).recommended is None
    r.samples[0].aqi=120
    pollution.summarize(r)
    assert rank([r],Goals(priority="fitness")).recommended is None
    assert "pollution" in r.unmet[0]
    r.unmet=[]
    assert not adventure.quests([r],True)[0].eligible
    r.samples[0].aqi=20
    pollution.summarize(r)
    r.weather[0].code=95
    assert "Forecast" in adventure.reward_block(r,True)
    r.weather.clear()
    assert "Incomplete" in adventure.reward_block(r,True)


@pytest.mark.parametrize("text,mode,journey,expected",[
    ("Give me a 5K running route with the cleanest air.","running","workout",{"target_km":5,"priority":"cleanest"}),
    ("I want to burn 300 calories jogging within 40 minutes.","jogging","workout",{"min_calories":300,"max_minutes":40}),
    ("Find me a relaxing 30-minute walk through parks.","walking","workout",{"target_minutes":30,"prefer_parks":True}),
    ("I asked for 10 mins","cycling","workout",{"target_minutes":10}),
    ("10 minutes max","cycling","workout",{"max_minutes":10,"target_minutes":None}),
    ("Plan a challenging 10K run with hills but avoid highly polluted areas.","running","workout",{"target_km":10,"prefer_hills":True,"priority":"cleanest"}),
    ("Give me a circular running route starting from my current location.","running","workout",{}),
])
def test_natural_language_examples(text,mode,journey,expected):
    req=resolve_request(PlanRequest(origin=ORIGIN,preferences=text))
    assert (req.activity,req.journey)==(mode,journey)
    goals=fallback_goals(req)
    assert all(getattr(goals,k)==v for k,v in expected.items())


def test_open_meteo_forecast_and_terrain_limits():
    hour=datetime(2026,12,3,tzinfo=timezone.utc)
    data={"time":["2026-12-03T00:00"],"temperature_2m":[10.0],"wind_speed_10m":[8]}
    assert weather.at_hour(data,hour,"Start").temperature==10.0
    assert weather.at_hour(data,hour.replace(day=4),"Finish").time is None
    r=route()
    r.samples=[Sample(km=i,elevation=v) for i,v in enumerate([0,2,100,2,4,5])]
    assert elevation.gain(r)==5
    r.samples[-1].elevation=None
    assert elevation.gain(r) is None


@pytest.mark.parametrize("mode,travel,pace,minutes",[("cycling","BICYCLE",None,50),("walking","WALK",None,50),("running","WALK",6,30),("jogging","WALK",8,40)])
def test_provider_requests_use_right_route_mode(mode,travel,pace,minutes):
    def handle(request):
        data=json.loads(request.content)
        assert data["travelMode"]==travel and data["computeAlternativeRoutes"] is True
        assert "routes.warnings" in request.headers["X-Goog-FieldMask"]
        row={"distanceMeters":5000,"duration":"3000s","polyline":{"encodedPolyline":ENCODED},"warnings":["Provider warning."]}
        return httpx.Response(200,json={"routes":[row,row]})
    async def work():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            routes=await routing.compute(http,"test",ORIGIN,DEST,10,activity=mode,pace=pace)
        assert len(routes)==1
        assert routes[0].geometry==geometry.decode(ENCODED)
        assert routes[0].metrics.minutes==minutes and "Provider warning." in routes[0].warnings
    asyncio.run(work())


def test_loop_returns_only_provider_geometry(monkeypatch):
    returned=[]
    async def compute(client,key,start,end,limit,via,mode,pace):
        assert mode=="walking" and start==end and len(via)==2
        r=route(activity=mode)
        r.geometry=[start,*via,end]
        returned.append(r.geometry)
        return [r]
    monkeypatch.setattr(routing,"compute",compute)
    req=PlanRequest(activity="walking",journey="workout",origin=ORIGIN,target_km=5)
    routes=asyncio.run(activities.loops(None,"test",ORIGIN,req,5,fallback_goals(req)))
    assert len(routes)==2 and all(r.geometry in returned for r in routes)


def test_time_goal_sizes_workout_even_with_distance_target(monkeypatch):
    async def compute(client, key, start, end, limit, via, mode, pace):
        km = geometry.distance(start, via[0]) * 4.8 / 1000
        r = route(km=km, minutes=km * pace, activity=mode)
        r.geometry = [start, *via, end]
        return [r]

    monkeypatch.setattr(routing, "compute", compute)
    req = PlanRequest(origin=ORIGIN, journey="workout", activity="running",
                      pace=6, target_km=5, preferences="10 mins")
    goals = fallback_goals(req)
    candidates = asyncio.run(activities.loops(None, "test", ORIGIN, req, 5, goals))
    assert all(r.metrics.minutes == pytest.approx(10, abs=.2) for r in candidates)
    assert rank(candidates, goals).recommended is None
    goals.target_km = None
    assert rank(candidates, goals).recommended is not None


def test_no_duration_match_shows_nearest_instead_of_longest_clean_route():
    near = route(id="near", minutes=12, aqi=45)
    far = route(id="far", minutes=29, aqi=5)
    result = rank([near, far], Goals(target_minutes=10, priority="cleanest"))
    assert result.recommended is None and result.closest == "near"
    assert "10-minute target" in result.explanation


def test_shared_sample_request_dedup_and_cancellation_recovery():
    async def work():
        ctx=Evaluation(PlanRequest(origin=ORIGIN,destination=DEST),None,False)
        hit=0
        async def load():
            nonlocal hit
            hit+=1
            await asyncio.sleep(.02)
            return "observed"
        interrupted=asyncio.create_task(ctx.resource("sample",load))
        await asyncio.sleep(.001)
        interrupted.cancel()
        with pytest.raises(asyncio.CancelledError):await interrupted
        assert await asyncio.gather(*(ctx.resource("sample",load) for _ in range(3)))==["observed"]*3
        assert hit==1
        await ctx.close()
    asyncio.run(work())


def test_unknown_or_unready_tool_rejected():
    async def go():
        ctx=Evaluation(PlanRequest(origin=ORIGIN,destination=DEST),None,True)
        for name,args in [("unknown",{}),("rank_routes",{}),("calculate_calories",{"kcal":10000})]:
            with pytest.raises(ValueError):await ctx.call(name,args)
        assert all(a.status=="failed" for a in ctx.activity)
    asyncio.run(go())


def test_native_bearer_and_lambda_sigv4_signing(monkeypatch):
    # Intercept before network I/O; the secret used by this test is synthetic.
    monkeypatch.setenv("AWS_EC2_METADATA_DISABLED","true")
    monkeypatch.setenv("AWS_BEARER_TOKEN_BEDROCK","synthetic-test-token")
    monkeypatch.setenv("AWS_ACCESS_KEY_ID","test")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY","test")
    monkeypatch.setenv("BEDROCK_REGION","us-west-2")
    class Captured(Exception):pass
    for is_lambda,expected in [(False,"Bearer "),(True,"AWS4-HMAC-SHA256 ")]:
        if is_lambda:monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME","test")
        else:monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME",raising=False)
        client=bedrock.runtime()
        def before_send(request,**kw):
            assert request.headers["Authorization"].decode().startswith(expected)
            raise Captured()
        client.meta.events.register("before-send.bedrock-runtime.Converse",before_send)
        with pytest.raises(Captured):
            client.converse(modelId="test",messages=[{"role":"user","content":[{"text":"hi"}]}])


@pytest.mark.parametrize("code,message,fragment",[
    ("AccessDeniedException","Invalid API key","rejected"),
    ("ExpiredTokenException","credentials expired","expired"),
    ("AccessDeniedException","Not authorized","denied"),
    ("ValidationException","invalid region","region")
])
def test_auth_errors_are_sanitized(code,message,fragment):
    exc=ClientError({"Error":{"Code":code,"Message":message+" private-secret-value"}},"Converse")
    assert fragment in bedrock.diagnosis(exc) and "private-secret-value" not in bedrock.diagnosis(exc)


@pytest.mark.parametrize("on_lambda", [False, True])
def test_provider_dns_retry_keeps_same_tls_hostname(monkeypatch, on_lambda):
    from app.open_meteo import OpenMeteo
    monkeypatch.setenv("OPEN_METEO_DNS_RETRY","true")
    if on_lambda:
        monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "test")
    else:
        monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)
    requests=[]
    def handle(req):
        requests.append(req)
        if req.url.host=="api.open-meteo.com":raise httpx.ConnectTimeout("connect")
        if req.url.host=="dns.google":
            assert dict(req.url.params)=={"name":"api.open-meteo.com","type":"A"}
            return httpx.Response(200,json={"Answer":[{"type":1,"name":"api.open-meteo.com.","data":"8.8.8.8"}]})
        assert req.headers["Host"]=="api.open-meteo.com" and req.extensions["sni_hostname"]=="api.open-meteo.com"
        return httpx.Response(200,json={"elevation":[15.]})
    async def work():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            meteo=OpenMeteo(client)
            assert await elevation.fetch(meteo,[ORIGIN])==[15]
            assert await elevation.fetch(meteo,[DEST])==[15]
    asyncio.run(work())
    assert len(requests)==4


def test_provider_dns_retry_can_be_disabled(monkeypatch):
    from app.open_meteo import OpenMeteo
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME","test")
    monkeypatch.setenv("OPEN_METEO_DNS_RETRY","false")
    async def work():
        def refuse(req):
            assert req.url.host=="api.open-meteo.com"
            raise httpx.ConnectTimeout("connect")
        async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as client:
            with pytest.raises(httpx.ConnectTimeout):await elevation.fetch(OpenMeteo(client),[ORIGIN])
    asyncio.run(work())


def test_api_demo_rerank_and_live_missing_key(monkeypatch):
    from app.main import app, buckets
    monkeypatch.setenv("DEMO_MODE","true")
    buckets.clear()
    async def work():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as client:
            data={"origin":"Alamo Square","destination":"Ferry Building","weight_kg":75}
            res=await client.post("/api/plan",json=data)
            assert res.status_code==200
            plan=res.json()
            assert plan["mode"]=="demo" and plan["engine"]=="deterministic"
            assert all(not r["geometry"] for r in plan["routes"])
            assert all(not q["eligible"] for q in plan["quests"])
            rr=await client.post("/api/recommend",json={"priority":"fastest","routes":plan["routes"]})
            assert rr.status_code==200 and rr.json()["activity"]["name"]=="rank_routes"
            assert (await client.get("/api/air/tiles/17/0/0")).status_code==400
            assert (await client.get("/api/air/tiles/1/0/0")).status_code==503
            assert (await client.post("/api/plan",json={**data,"weight_kg":0})).status_code==422
            monkeypatch.setenv("DEMO_MODE","false")
            monkeypatch.delenv("GOOGLE_MAPS_SERVER_KEY",raising=False)
            res=await client.post("/api/plan",json=data)
            assert res.status_code==503
    asyncio.run(work())


def test_actual_converse_loop_with_scripted_provider(monkeypatch):
    monkeypatch.setenv("BEDROCK_MODEL_ID","test")
    ctx=Evaluation(PlanRequest(origin=ORIGIN,destination=DEST),None,False)
    async def mock_routes(*args,**kw):return [route()]
    async def mock_geocode(client,key,v):return v,"US","Test"
    async def metric(name,r):return True
    monkeypatch.setattr(routing,"compute",mock_routes)
    monkeypatch.setattr(routing,"geocode",mock_geocode)
    ctx.metric=metric
    ctx.key="test"
    class Client:
        calls=0
        def converse(self,**kwargs):
            self.calls+=1
            specs=kwargs["toolConfig"]["tools"]
            names=[t["toolSpec"]["name"] for t in specs]
            if self.calls>1:
                assert all("toolResult" in block for block in kwargs["messages"][-1]["content"])
            content=[]
            for n in names:
                args={"choices":[{"route_id":"route-1","theme":"Green Escape","story":"quiet"}]} if n=="design_adventures" else {}
                content.append({"toolUse":{"toolUseId":"tooluse_"+str(self.calls)+n,"name":n,"input":args}})
            return {"output":{"message":{"role":"assistant","content":content}}}
    async def work():
        assert await agent.direct(ctx,Client())=="bedrock"
        plan=await ctx.finish("bedrock")
        assert plan.ranking.recommended=="route-1" and plan.quests[0].title=="Green Escape"
        await ctx.close()
    asyncio.run(work())


def test_regeneration_rotates_only_loop_waypoint_proposals(monkeypatch):
    batches=[]
    async def compute(client,key,start,end,maximum,via,mode,pace):
        batches.append(via)
        return []
    monkeypatch.setattr(routing,"compute",compute)
    req=PlanRequest(origin=ORIGIN,journey="workout",target_km=5,variant=0)
    for variant in [0,1,0]:
        r=req.model_copy(update={"variant":variant})
        assert asyncio.run(activities.loops(None,"test",ORIGIN,r,4,fallback_goals(r)))==[]
    assert batches[0]!=batches[2] and batches[0]==batches[4]
    with pytest.raises(ValueError):PlanRequest(origin=ORIGIN,variant=360)

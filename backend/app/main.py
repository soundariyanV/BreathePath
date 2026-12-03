import asyncio
import os
from collections import defaultdict,deque
from pathlib import Path
from time import monotonic,perf_counter
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from dotenv import load_dotenv
import httpx
from mangum import Mangum
from . import agent
from .adventure import quests
from .evaluation import Evaluation
from .intent import resolve_request
from .models import Activity, Goals, Plan, PlanRequest, RecommendRequest, Recommendation, Quest
from .scoring import rank

load_dotenv(Path(__file__).resolve().parents[2]/".env")
app=FastAPI(title="BreathePath",version="1.0")
origins=[s.strip() for s in os.getenv("ALLOWED_ORIGINS","http://localhost:5173,http://127.0.0.1:5173").split(",") if s.strip()]
app.add_middleware(CORSMiddleware,allow_origins=origins,allow_methods=["POST","GET"],allow_headers=["Content-Type"])
buckets=defaultdict(deque)

def demo_mode():
    return os.getenv("DEMO_MODE","false").lower()=="true"

def throttle(request,scope,maximum):
    # Take identity from the trusted API Gateway event or socket, never an arbitrary forwarded header.
    rc=request.scope.get("aws.event",{}).get("requestContext",{})
    ip=rc.get("http",{}).get("sourceIp") or (request.client.host if request.client else "local")
    now=monotonic()
    if len(buckets)>2048:
        for k in list(buckets):
            if not buckets[k] or buckets[k][-1]<now-60: del buckets[k]
    q=buckets[scope,ip]
    while q and q[0]<now-60: q.popleft()
    if len(q)>=maximum: raise HTTPException(429,"Request limit reached. Try again in a minute.",headers={"Retry-After":"60"})
    q.append(now)

@app.middleware("http")
async def limits(request,call_next):
    if request.method=="POST":
        size=0
        parts=[]
        async for chunk in request.stream():
            size+=len(chunk)
            if size>2_000_000: return JSONResponse({"detail":"Request is too large."},413)
            parts.append(chunk)
        request._body=b"".join(parts)
    response=await call_next(request)
    response.headers["Cache-Control"]="no-store"
    return response

@app.exception_handler(RequestValidationError)
async def invalid(request,exc):
    return JSONResponse({"detail":"Invalid input. Check locations, numbers and request limits."},422)

@app.get("/health")
def health():
    return {"status":"ok","mode":"demo" if demo_mode() else "live","routing_configured":bool(os.getenv("GOOGLE_MAPS_SERVER_KEY"))}

@app.post("/api/plan",response_model=Plan)
async def plan(body:PlanRequest,request:Request):
    throttle(request,"plan",12)
    body=resolve_request(body)
    if body.journey=="destination" and body.destination is None: raise HTTPException(422,"Enter a destination.")
    if body.journey=="workout" and body.via: raise HTTPException(422,"A via point is supported in destination mode.")
    if demo_mode() and body.journey=="workout": raise HTTPException(422,"Circular workouts require live routes.")
    if body.journey=="destination" and body.origin==body.destination: raise HTTPException(422,"Choose two different locations.")
    if demo_mode() and body.via: raise HTTPException(422,"The synthetic demo has fixed routes. Remove the via point.")
    if not demo_mode() and not os.getenv("GOOGLE_MAPS_SERVER_KEY"):
        raise HTTPException(503,"Live routing needs GOOGLE_MAPS_SERVER_KEY in the backend environment.")
    try:
        async with asyncio.timeout(float(os.getenv("PLAN_TIMEOUT","75"))):
            async with httpx.AsyncClient(timeout=httpx.Timeout(5,connect=2)) as http:
                ctx=Evaluation(body,http,demo_mode())
                try:
                    try:
                        engine=await asyncio.wait_for(agent.direct(ctx),timeout=float(os.getenv("AGENT_TIMEOUT","34")))
                    except TimeoutError:
                        ctx.notes.append("Bedrock tool budget expired. Deterministic planning resumed.")
                        engine="deterministic"
                    return await ctx.finish(engine)
                finally:
                    await ctx.close()
    except TimeoutError: raise HTTPException(504,"The evaluation timed out. Please try again.") from None
    except ValueError as exc:
        msg=str(exc)
        safe=next((m for m in ["The synthetic demo covers","No activity-accessible route was returned","A location could not be found"] if msg.startswith(m)),None)
        raise HTTPException(422,msg if safe else "Unable to evaluate these route inputs.") from None
    except Exception: raise HTTPException(502,"A routing provider could not complete the request. Check API access and try again.") from None

class Ranked(Recommendation):
    quests:list[Quest]

@app.post("/api/recommend",response_model=Ranked)
async def recommend(body:RecommendRequest,request:Request):
    throttle(request,"rank",90)
    start=perf_counter()
    goals=Goals(**body.model_dump(include=set(Goals.model_fields)))
    ranking=rank(body.routes,goals)
    return Ranked(routes=body.routes,ranking=ranking,activity=Activity(name="rank_routes",status="done",ms=round((perf_counter()-start)*1000)),quests=quests(body.routes,not demo_mode()))

@app.get("/api/air/tiles/{z}/{x}/{y}")
async def tile(z:int,x:int,y:int,request:Request):
    if not 0<=z<=16 or not(0<=x<2**z and 0<=y<2**z): raise HTTPException(400,"Invalid tile coordinates.")
    origin=request.headers.get("origin")
    if origin and origin not in origins: raise HTTPException(403,"Origin is not allowed.")
    throttle(request,"tile",240)
    key=os.getenv("GOOGLE_MAPS_SERVER_KEY")
    if not key or demo_mode(): raise HTTPException(503,"Live air quality tiles are unavailable.")
    try:
        async with httpx.AsyncClient(timeout=4) as http:
            res=await http.get(f"https://airquality.googleapis.com/v1/mapTypes/US_AQI/heatmapTiles/{z}/{x}/{y}",headers={"X-Goog-Api-Key":key})
        res.raise_for_status()
        if not res.content.startswith(b"\x89PNG\r\n\x1a\n"): raise ValueError()
        return Response(res.content,media_type="image/png",headers={"X-Content-Type-Options":"nosniff"})
    except Exception: raise HTTPException(502,"Air quality tile unavailable.") from None

handler=Mangum(app,lifespan="off")

import json
from pathlib import Path
from .activities import PACE
from .models import Metrics, Route, Sample, Weather

FIXTURE = json.loads(Path(__file__).with_name("demo.json").read_text())

def routes(request):
    ends = [str(request.origin).casefold(),str(request.destination).casefold()]
    expected = [FIXTURE[k].casefold() for k in ("origin","destination")]
    reverse = ends == expected[::-1]
    if not reverse and ends != expected:
        raise ValueError("The synthetic demo covers Alamo Square and Ferry Building only. Use live mode for other locations.")
    result = []
    for i,r in enumerate(FIXTURE["routes"]):
        profile = r["elevation"][::-1] if reverse else r["elevation"]
        samples = [Sample(km=j*r["km"]/(len(profile)-1),elevation=v,aqi=r["aqi"],pm25=r["pm25"],time=FIXTURE["time"]) for j,v in enumerate(profile)]
        result.append(Route(activity=request.activity,id=f"route-{i+1}",name=r["name"],metrics=Metrics(km=r["km"],minutes=r["km"]*(request.pace or PACE[request.activity]) if request.activity!="cycling" or request.pace else r["minutes"]),samples=samples,
            weather=[Weather(place="Start",time=FIXTURE["time"],temperature=18,humidity=72,rain=0,wind=12,direction=265,code=2)]))
    return result

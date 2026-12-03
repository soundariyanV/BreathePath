from .models import Route

def summarize(route: Route):
    m = route.metrics
    m.peak_aqi=max((s.aqi for s in route.samples if s.aqi is not None), default=None)
    for field, coverage in [("aqi","aqi_coverage"),("pm25","pm_coverage")]:
        weighted = minutes = 0.
        for a,b in zip(route.samples, route.samples[1:]):
            x,y = getattr(a,field),getattr(b,field)
            if x is None or y is None:
                continue
            dt = (b.km-a.km)/m.km*m.minutes
            weighted += (x+y)/2*dt
            minutes += dt
        setattr(m,field,weighted/minutes if minutes else None)
        setattr(m,coverage,min(1,minutes/m.minutes))
        if field=="pm25":
            m.exposure = weighted if minutes else None

async def lookup(client, key, p, country):
    body = {"location":{"latitude":p.lat,"longitude":p.lng},"universalAqi":False,
            "customLocalAqis":[{"regionCode":country,"aqi":"usa_epa"}],
            "extraComputations":["LOCAL_AQI","POLLUTANT_CONCENTRATION"]}
    r = await client.post("https://airquality.googleapis.com/v1/currentConditions:lookup",headers={"X-Goog-Api-Key":key},json=body)
    r.raise_for_status()
    data = r.json()
    aqi = next((i.get("aqi") for i in data.get("indexes",[]) if i.get("code")=="usa_epa"),None)
    concentration = next((p.get("concentration",{}) for p in data.get("pollutants",[]) if p.get("code")=="pm25"),{})
    return aqi, concentration.get("value") if concentration.get("units")=="MICROGRAMS_PER_CUBIC_METER" else None,data.get("dateTime")

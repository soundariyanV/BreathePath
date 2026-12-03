from .models import Metrics, Point, Route
from .geometry import decode, sample

WARNING = "Bicycling directions are in beta and may sometimes be missing clear sidewalks or bicycling paths. Use caution."

async def geocode(client,key,address):
    params = {"key":key}
    if isinstance(address,Point):
        params["latlng"] = f"{address.lat},{address.lng}"
    else:
        params["address"] = address
    res = await client.get("https://maps.googleapis.com/maps/api/geocode/json",params=params)
    res.raise_for_status()
    data = res.json()
    if data.get("status")=="ZERO_RESULTS":
        raise ValueError("A location could not be found. Include the city and try again.")
    if data.get("status")!="OK": raise RuntimeError("Geocoding unavailable")
    hit = data["results"][0]
    country = next((c["short_name"] for c in hit["address_components"] if "country" in c["types"]),None)
    city = next((c["long_name"] for c in hit["address_components"] if "locality" in c["types"]),hit["formatted_address"])
    return address if isinstance(address,Point) else Point(**hit["geometry"]["location"]),country,city

async def compute(client,key,start,end,maximum,via=None,activity="cycling",pace=None):
    from .activities import PACE
    mode="BICYCLE" if activity=="cycling" else "WALK"
    def waypoint(p):
        return {"location":{"latLng":{"latitude":p.lat,"longitude":p.lng}}}
    body = {"origin":waypoint(start),"destination":waypoint(end),"travelMode":mode,"computeAlternativeRoutes":via is None,"polylineQuality":"HIGH_QUALITY"}
    if via: body["intermediates"] = [waypoint(p) for p in (via if isinstance(via,list) else [via])]
    res = await client.post("https://routes.googleapis.com/directions/v2:computeRoutes",json=body,
        headers={"X-Goog-Api-Key":key,"X-Goog-FieldMask":"routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.warnings,routes.description"})
    res.raise_for_status()
    routes = []
    seen = set()
    for row in res.json().get("routes",[])[:4]:
        line = row["polyline"]["encodedPolyline"]
        if line in seen: continue
        seen.add(line)
        points = decode(line)
        km = row["distanceMeters"]/1000
        if km<=0 or len(points)<2: continue
        routes.append(Route(activity=activity,id=f"route-{len(routes)+1}",name=row.get("description") or f"{activity.title()} route {len(routes)+1}",geometry=points,
            samples=sample(points,km,maximum),metrics=Metrics(km=km,minutes=km*(pace or PACE[activity]) if activity in ("running","jogging") or pace else float(row["duration"].removesuffix("s"))/60),
            warnings=list(dict.fromkeys([WARNING if mode=="BICYCLE" else "Walking directions are in beta. Use caution as routes may lack sidewalks or pedestrian paths.",*row.get("warnings",[])]))))
    return routes

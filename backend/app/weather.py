from datetime import datetime, timezone
from .models import Weather

FIELDS = ["temperature_2m","relative_humidity_2m","precipitation","wind_speed_10m","wind_direction_10m","weather_code"]

async def forecast(client,p):
    data = await client.get("/v1/forecast",params={"latitude":p.lat,"longitude":p.lng,
        "hourly":",".join(FIELDS),"forecast_days":2,"timezone":"GMT"})
    return data["hourly"]

def at_hour(data,arrival,place):
    times = [datetime.fromisoformat(t).replace(tzinfo=timezone.utc) for t in data["time"]]
    i = min(range(len(times)),key=lambda i:abs((times[i]-arrival).total_seconds()))
    if abs((times[i]-arrival).total_seconds()) > 3600:
        return Weather(place=place)
    values = {key:data.get(field,[None]*len(times))[i] for key,field in zip(["temperature","humidity","rain","wind","direction","code"],FIELDS)}
    return Weather(place=place,time=times[i].isoformat(),**values)

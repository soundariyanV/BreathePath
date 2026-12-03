from statistics import median

async def fetch(client,points):
    data = await client.get("/v1/elevation",params={
        "latitude":",".join(str(p.lat) for p in points),"longitude":",".join(str(p.lng) for p in points)})
    values = data["elevation"]
    if len(values)!=len(points):
        raise ValueError("Incomplete elevation response")
    return values

def gain(route):
    values = [s.elevation for s in route.samples]
    if len(values)<2 or None in values:
        return None
    smooth = [values[0]] + [median(values[i-1:i+2]) for i in range(1,len(values)-1)] + [values[-1]]
    return sum(max(0,b-a) for a,b in zip(smooth,smooth[1:]))

from bisect import bisect_left
from math import asin, ceil, cos, radians, sin, sqrt
from .models import Point, Sample

def distance(a: Point,b: Point):
    h = sin(radians(b.lat-a.lat)/2)**2 + cos(radians(a.lat))*cos(radians(b.lat))*sin(radians(b.lng-a.lng)/2)**2
    return 12742000 * asin(sqrt(min(1,h)))

def decode(line: str):
    values = []
    offset = value = 0
    for char in line:
        n = ord(char)-63
        if not 0 <= n <= 63 or offset > 30:
            raise ValueError("Invalid route geometry")
        value |= (n & 31) << offset
        offset += 5
        if n < 32:
            values.append(~(value >> 1) if value & 1 else value >> 1)
            offset = value = 0
    if offset or len(values)%2:
        raise ValueError("Incomplete route geometry")
    lat = lng = 0
    points = []
    for i in range(0,len(values),2):
        lat += values[i]
        lng += values[i+1]
        points.append(Point(lat=lat/1e5,lng=lng/1e5))
    return points

def sample(points: list[Point], km: float, maximum: int=20):
    cumulative = [0.]
    for a,b in zip(points,points[1:]):
        cumulative.append(cumulative[-1]+distance(a,b))
    length = cumulative[-1]
    if length <= 0:
        raise ValueError("Empty route")
    count = min(max(2,maximum),20,max(2,ceil(length/500)+1))
    result = []
    for i in range(count):
        fraction = i/(count-1)
        target = fraction * length
        j = max(1,bisect_left(cumulative,target))
        f = (target-cumulative[j-1]) / max(cumulative[j]-cumulative[j-1],1e-9)
        a,b = points[j-1:j+1]
        result.append(Sample(lat=a.lat+(b.lat-a.lat)*f,lng=a.lng+(b.lng-a.lng)*f,km=km*fraction))
    return result

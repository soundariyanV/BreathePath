"""2024 Adult Compendium level-ground activities, using average workout speed."""
from .models import Metrics

RUN_BANDS = [
    (3.15, 3.3), (4.1, 6.5), (4.55, 7.8), (5.1, 8.5), (5.65, 9.0),
    (6.15, 9.3), (6.7, 10.5), (7, 11), (7.5, 11.8), (8, 12),
    (8.6, 12.5), (9, 13), (9.45, 14.8), (10, 14.8), (11, 16.8),
    (12, 18.5), (13, 19.8), (14, 23),
]


def met_for(activity: str, mph: float):
    if activity == "cycling":
        # The >20 mph Compendium category is unassisted racing, without drafting.
        if mph > 20:
            return 16.8
        bands = [(10, 4.0), (12, 6.8), (14, 8.0), (16, 10.0)]
        return next((met for upper, met in bands if mph < upper), 12.0)
    if activity == "walking":
        bands = [(2, 2.3), (2.5, 2.8), (2.8, 3.0), (3.5, 3.8),
                 (4, 4.8), (4.5, 5.5), (5, 7.0)]
        return next((met for upper, met in bands if mph < upper), 8.5)
    # Use the nearest published speed for gaps between running/jogging categories.
    return min(RUN_BANDS, key=lambda band: abs(band[0] - mph))[1]


def calculate(metrics: Metrics, weight: float, activity: str = "cycling"):
    mph = metrics.km / 1.609344 / (metrics.minutes / 60)
    met = met_for(activity, mph)
    factor = 3.5 * weight / 200 * metrics.minutes
    metrics.mph, metrics.met = mph, met
    metrics.active, metrics.total = (met - 1) * factor, met * factor

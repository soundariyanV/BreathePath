export const api = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
export const activities = ["cycling", "running", "jogging", "walking"] as const;
export type Mode = (typeof activities)[number];
export const priorities = [
  "balanced",
  "cleanest",
  "fastest",
  "fitness",
] as const;
export type Priority = (typeof priorities)[number];
export type Point = { lat: number; lng: number };
export type Sample = {
  lat: number | null;
  lng: number | null;
  km: number;
  aqi: number | null;
  pm25: number | null;
  time: string | null;
  elevation: number | null;
};
export type Weather = {
  place: string;
  time: string | null;
  temperature: number | null;
  humidity: number | null;
  rain: number | null;
  wind: number | null;
  direction: number | null;
  code: number | null;
};
export type Metrics = {
  km: number;
  minutes: number;
  aqi: number | null;
  peak_aqi: number | null;
  pm25: number | null;
  exposure: number | null;
  aqi_coverage: number;
  pm_coverage: number;
  active: number;
  total: number;
  met: number;
  mph: number;
  gain: number | null;
};
export type Route = {
  id: string;
  activity: Mode;
  name: string;
  geometry: Point[];
  samples: Sample[];
  metrics: Metrics;
  weather: Weather[];
  warnings: string[];
  tags: Priority[];
  unmet: string[];
  score: number;
};
export type Quest = {
  route_id: string;
  title: string;
  narrative: string;
  criteria: string;
  checkpoints: number;
  xp: number;
  eligible: boolean;
  reason: string | null;
};
export type Event = { name: string; status: string; ms: number };
export type Goals = {
  target_minutes: number | null;
  priority: Priority;
  max_minutes: number | null;
  min_calories: number | null;
  max_aqi: number | null;
  max_gain: number | null;
  target_km: number | null;
  prefer_hills: boolean;
  prefer_parks: boolean;
};
export type Plan = {
  journey?: "destination" | "workout";
  mode: "demo" | "live";
  engine: "bedrock" | "deterministic";
  routes: Route[];
  quests: Quest[];
  ranking: {
    recommended: string | null;
    closest: string;
    explanation: string;
    goals: Goals;
  };
  region_label: string;
  activity: Event[];
  sources: string[];
  limitations: string[];
  evaluated_at: string;
};
export const num = (n: number | null | undefined, places = 0) =>
  n == null ? "—" : n.toFixed(places);
export const pace = (r: Route) => {
  const s = Math.round((r.metrics.minutes / r.metrics.km) * 60);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};
export const routeColors = [
  "#087c8c",
  "#8060ba",
  "#d3763d",
  "#4569b3",
  "#be4976",
];
export const colorOf = (id: string) =>
  routeColors[(Number(id.split("-").pop()) - 1) % routeColors.length] ||
  routeColors[0];
export const weatherName = (code: number | null | undefined) =>
  code == null
    ? "Unavailable"
    : code === 0
      ? "Clear skies"
      : code <= 2
        ? "Partly cloudy"
        : code === 3
          ? "Overcast"
          : code <= 48
            ? "Fog"
            : code <= 57
              ? "Drizzle"
              : code <= 67
                ? "Rain"
                : code <= 77
                  ? "Snow"
                  : code <= 82
                    ? "Showers"
                    : code < 95
                      ? "Snow showers"
                      : "Thunderstorms";
export async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(api + path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(85000),
  });
  const json = await res.json();
  if (!res.ok)
    throw new Error(
      typeof json.detail === "string"
        ? json.detail
        : "The request failed. Please try again.",
    );
  return json;
}

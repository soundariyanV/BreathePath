import { lazy, Suspense, useId, useRef, useState, type PointerEvent } from "react";
import { ArrowUpRight, ChevronDown, Clapperboard, Clock3, Flame, Mountain, RefreshCw, Route as RouteIcon, Sparkles, Wind, Zap } from "lucide-react";
import { num, pace, weatherName, type Plan, type Quest, type Route } from "./data";
import "./results.css";

const Profile = lazy(() => import("./ElevationChart"));

type Props = {
  plan: Plan;
  route: Route;
  quest?: Quest;
  onPick: (id: string) => void;
  onPreview: () => void;
  onRegenerate: () => void;
  onAdventure: () => void;
  disabled: boolean;
  hidden?: boolean;
};

const detailLabel = {
  balanced: "Balanced",
  cleanest: "Cleanest air",
  fastest: "Fastest",
  fitness: "Fitness",
};

function units(value: number | null | undefined, unit: string, places = 0) {
  return value == null ? "—" : num(value, places) + " " + unit;
}

export default function AdventureResults({
  plan, route, quest, onPick, onPreview, onRegenerate, onAdventure, disabled, hidden,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [profile, setProfile] = useState<"elevation" | "aqi">("elevation");
  const dragStart = useRef<number | null>(null);
  const dragged = useRef(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const detailsId = useId();
  const titleId = useId();
  const metrics = route.metrics;
  const isRecommended = plan.ranking.recommended === route.id;
  const activeIndex = plan.routes.findIndex(({ id }) => id === route.id);
  const airProfile = route.samples.some(({ aqi }) => aqi != null);
  const selectedProfile = airProfile ? profile : "elevation";
  const hasProfile = route.samples.some((sample) => sample[selectedProfile] != null);
  const allWarnings = [...new Set(plan.routes.flatMap(({ warnings }) => warnings))];

  const headlineStats = [
    { icon: RouteIcon, label: "Distance", value: num(metrics.km, 1), unit: "km" },
    { icon: Clock3, label: "Time", value: num(metrics.minutes), unit: "min" },
    { icon: Flame, label: "Active energy", value: num(metrics.active), unit: "kcal" },
    { icon: Wind, label: "US AQI", value: num(metrics.aqi), unit: "" },
    { icon: Mountain, label: "Gain", value: num(metrics.gain), unit: "m" },
    { icon: Zap, label: "Quest", value: quest?.eligible ? "+" + num(quest.xp) : "—", unit: "XP", reward: true },
  ];

  const detailStats = [
    ["Mean / peak US AQI", num(metrics.aqi) + " / " + num(metrics.peak_aqi)],
    ["Mean PM2.5", units(metrics.pm25, "µg/m³", 1)],
    ["Covered exposure", units(metrics.exposure, "µg·min/m³")],
    ["AQI / PM coverage", num(metrics.aqi_coverage * 100) + "% / " + num(metrics.pm_coverage * 100) + "%"],
    ["Active / total energy", num(metrics.active) + " / " + num(metrics.total) + " kcal"],
    [route.activity === "cycling" ? "Average speed" : "Average pace", route.activity === "cycling" ? units(metrics.mph, "mph", 1) : metrics.km > 0 ? pace(route) + " min/km" : "—"],
    ["Intensity", units(metrics.met, "MET", 1)],
  ];

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (dragStart.current === null) return;
    const travel = event.clientY - dragStart.current;
    dragStart.current = null;
    if (Math.abs(travel) > 25) {
      dragged.current = true;
      setExpanded(travel < 0);
    }
  }

  function finishSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || disabled) return;
    const x = event.clientX - start.x;
    if (Math.abs(x) < 35 || Math.abs(x) <= Math.abs(event.clientY - start.y)) return;
    swiped.current = true;
    const next = plan.routes[activeIndex + (x < 0 ? 1 : -1)];
    if (next) onPick(next.id);
  }

  return (
    <section className="adventure-results" hidden={hidden} aria-labelledby={titleId}>
      <button
        type="button"
        className="results-grip"
        aria-label={expanded ? "Collapse route details" : "Expand route details"}
        aria-expanded={expanded}
        aria-controls={detailsId}
        onPointerDown={(event) => {
          dragged.current = false;
          if (event.pointerType !== "touch") return;
          dragStart.current = event.clientY;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={finishDrag}
        onPointerCancel={() => { dragStart.current = null; }}
        onClick={(event) => {
          if (!dragged.current || event.detail === 0) setExpanded((open) => !open);
          dragged.current = false;
        }}
      >
        <span />
      </button>
      <div className="results-header">
        <div className="results-heading">
          <div className="results-status">
            {isRecommended
              ? <><Sparkles size={12} /> Recommended</>
              : plan.ranking.closest === route.id ? "Closest match" : "Alternative route"}
            {plan.mode === "demo" && <span>· Sample data</span>}
          </div>
          <h2 id={titleId}>{route.name}</h2>
        </div>
        <button type="button" className="results-toggle" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
          <span>Route details</span>
          <ChevronDown size={17} />
        </button>
      </div>
      <div
        className="results-routes"
        aria-label="Route alternatives"
        role="group"
        onPointerDown={(event) => {
          swiped.current = false;
          if (event.pointerType === "touch") swipeStart.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerUp={finishSwipe}
        onPointerCancel={() => { swipeStart.current = null; }}
        onClickCapture={(event) => {
          if (swiped.current && event.detail > 0) event.stopPropagation();
          swiped.current = false;
        }}
      >
        {plan.routes.map((option, index) => (
          <button
            type="button"
            key={option.id}
            className="route-card"
            title={option.name + " · " + num(option.metrics.km, 1) + " km"}
            aria-label={option.name + " · " + num(option.metrics.km, 1) + " km"}
            aria-pressed={route.id === option.id}
            disabled={disabled}
            onClick={() => onPick(option.id)}
          >
            <span className="results-route-dot" />
            {option.tags[0] ? detailLabel[option.tags[0]] : "Route " + (index + 1)}
          </button>
        ))}
      </div>
      <dl className="results-metrics">
        {headlineStats.map(({ icon: Icon, label, value, unit, reward }) => (
          <div key={label} className={reward ? "results-reward" : undefined}>
            <dt><Icon size={13} /> {label}</dt>
            <dd>{value}{unit && <small>{unit}</small>}</dd>
          </div>
        ))}
      </dl>
      {route.unmet.length > 0 && <p className="results-tradeoff">{route.unmet.join(" · ")}</p>}
      <div className="results-actions">
        <button type="button" onClick={onRegenerate} disabled={disabled}><RefreshCw size={15} /> Regenerate</button>
        <button type="button" onClick={onPreview} disabled={disabled || plan.mode !== "live" || route.geometry.length < 2}><Clapperboard size={16} /> Flyover</button>
        <button type="button" onClick={onAdventure} className="results-cta" disabled={disabled}><span>Adventure</span> <ArrowUpRight size={16} /></button>
      </div>
      <div className="results-disclosure" id={detailsId} hidden={!expanded}>
        {expanded && (
          <>
            <div className="results-recommendation">
              <Sparkles size={16} />
              <div>
                <h3>Route recommendation</h3>
                <p>{plan.ranking.explanation}</p>
                <small>{plan.engine === "bedrock" ? "Amazon Bedrock" : "Deterministic planner"}</small>
              </div>
            </div>
            <section className="results-profile">
              <div>
                <h3>Route profile</h3>
                {airProfile && (
                  <div className="results-profile-switch" role="group" aria-label="Profile data">
                    <button type="button" aria-pressed={selectedProfile === "elevation"} onClick={() => setProfile("elevation")}>Elevation</button>
                    <button type="button" aria-pressed={selectedProfile === "aqi"} onClick={() => setProfile("aqi")}>Air quality</button>
                  </div>
                )}
              </div>
              {hasProfile ? (
                <div className="results-chart">
                  <Suspense fallback={<p>Loading route profile…</p>}>
                    <Profile route={route} metric={selectedProfile} />
                  </Suspense>
                </div>
              ) : <p>Elevation data unavailable.</p>}
            </section>
            <section>
              <h3>Route metrics</h3>
              <dl className="results-detail-metrics">
                {detailStats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
              {quest && <p>{quest.eligible ? quest.criteria : quest.reason}</p>}
            </section>
            <details className="results-sources">
              <summary>Conditions, warnings and data sources</summary>
              {route.weather.map((weather, index) => (
                <p key={weather.place + index}>
                  <strong>{weather.place}</strong> · {weatherName(weather.code)} · {units(weather.temperature, "°C")} ·
                  Humidity {units(weather.humidity, "%")} · Rain {units(weather.rain, "mm", 1)} ·
                  Wind {units(weather.wind, "km/h")} at {units(weather.direction, "°")} · {weather.time || "Time unavailable"}
                </p>
              ))}
              <p>Air sample time · {route.samples.find(({ time }) => time)?.time || "Unavailable"}</p>
              <p>Collected at {new Date(plan.evaluated_at).toLocaleString()}.</p>
              {[...new Set([...allWarnings, ...plan.limitations])].map((notice) => <p key={notice}>{notice}</p>)}
              {plan.sources.length > 0 && <p>{plan.sources.join(" · ")}</p>}
              <a href="/data.html" target="_blank" rel="noreferrer">Privacy, terms and data sources</a>
            </details>
          </>
        )}
      </div>
    </section>
  );
}

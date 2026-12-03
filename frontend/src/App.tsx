import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Activity,
  ArrowDownUp,
  ArrowRight,
  Bike,
  Check,
  ChevronDown,
  ChevronUp,
  PanelLeftClose,
  Compass,
  Flag,
  Flame,
  Footprints,
  HeartPulse,
  Leaf,
  X,
  LocateFixed,
  MapPin,
  Navigation,
  Orbit,
  Play,
  Route as RouteIcon,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trophy,
  Wind,
  Zap,
} from "lucide-react";
import RouteMap from "./RouteMap";
import {
  activities,
  num,
  priorities,
  request,
  type Mode,
  type Plan,
  type Point,
  type Priority,
} from "./data";
import { useAdventure } from "./game";
import AdventureResults from "./AdventureResults";
const icons = {
  cycling: Bike,
  running: Activity,
  jogging: HeartPulse,
  walking: Footprints,
};
const prIcons = {
  balanced: SlidersHorizontal,
  cleanest: Leaf,
  fastest: Zap,
  fitness: Flame,
};
const names = {
  balanced: "Balanced",
  cleanest: "Clean air",
  fastest: "Fastest",
  fitness: "Fitness",
};
const defaults = { cycling: "", running: "6", jogging: "7.5", walking: "12" };
type Tab = "Planner" | "Adventures" | "Tool activity";
const narrowScreen = window.matchMedia("(max-width:760px)");
function subscribeViewport(listener: () => void) {
  narrowScreen.addEventListener("change", listener);
  return () => narrowScreen.removeEventListener("change", listener);
}
function Pair({ label, value }: { label: string; value: string }) {
  return (
    <div className="pair">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
export default function App() {
  const [tab, setTab] = useState<Tab>("Planner"),
    [mode, setMode] = useState<Mode>("running"),
    [journey, setJourney] = useState("workout");
  const [origin, setOrigin] = useState("Alamo Square, San Francisco"),
    [dest, setDest] = useState("Ferry Building, San Francisco"),
    [coord, setCoord] = useState<Point | null>(null),
    [position, setPosition] = useState<Point | null>(null);
  const [weight, setWeight] = useState("70"),
    [minutes, setMinutes] = useState(""),
    [kcal, setKcal] = useState(""),
    [distance, setDistance] = useState("5"),
    [speed, setSpeed] = useState("6"),
    [via, setVia] = useState(""),
    [targetTime, setTargetTime] = useState("");
  const [preferences, setPreferences] = useState(""),
    [priority, setPriority] = useState<Priority>("balanced"),
    [more, setMore] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null),
    [chosen, setChosen] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [health, setHealth] = useState<
    "live" | "demo" | "offline" | "connecting"
  >("connecting");
  const [dirty, setDirty] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true),
    [previewRequest, setPreviewRequest] = useState(0),
    [previewing, setPreviewing] = useState(false);
  const [hill, setHill] = useState("any"),
    [airLimit, setAirLimit] = useState(""),
    [variant, setVariant] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(54);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [sameRoutes, setSameRoutes] = useState(false);
  const endPreview = useCallback(() => setPreviewing(false), []);
  const mobile = useSyncExternalStore(
    subscribeViewport,
    () => narrowScreen.matches,
  );
  const dragged = useRef(false);
  const route = plan?.routes.find((r) => r.id === chosen),
    quest = plan?.quests.find((q) => q.route_id === chosen);
  const game = useAdventure(route, quest, plan?.evaluated_at);
  const gameActive = !!game.ride;
  const pick = useCallback(
    (id: string) => {
      if (!gameActive) setChosen(id);
    },
    [gameActive],
  );
  async function ping() {
    try {
      const h = await request<{ mode: "live" | "demo" }>("/health");
      setHealth(h.mode);
      return h.mode;
    } catch {
      setHealth("offline");
      return null;
    }
  }
  useEffect(() => {
    void ping().then((h) => {
      if (h === "demo") {
        setJourney("destination");
        setDistance("");
        setOrigin("Alamo Square");
        setDest("Ferry Building");
      }
    });
  }, []);
  function changeActivity(next: Mode) {
    if (mode !== next) {
      setMode(next);
      setSpeed(defaults[next]);
      setPlan(null);
      setError("");
      game.dismiss();
    }
  }
  function locate(useOrigin = false) {
    if (!navigator.geolocation) {
      setError("Location is unavailable in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        setPosition(pos);
        if (useOrigin) {
          setCoord(pos);
          setOrigin("Current location");
          setDirty(true);
        }
      },
      () =>
        setError(
          "Location permission or signal is unavailable. Enter an origin instead.",
        ),
      { timeout: 12000, enableHighAccuracy: true },
    );
  }
  async function evaluate(regenerate = false) {
    const nextVariant = regenerate ? (variant + 1) % 360 : 0;
    setVariant(nextVariant);
    setSameRoutes(false);
    setBusy(true);
    setError("");
    game.stop();
    game.dismiss();
    try {
      const p = await request<Plan>("/api/plan", {
        variant: nextVariant,
        prefer_hills: hill === "hilly",
        max_gain: hill === "flat" ? 50 : null,
        max_aqi: airLimit ? Number(airLimit) : null,
        activity: mode,
        journey,
        origin: coord || origin,
        destination: journey === "workout" ? null : dest,
        via: journey === "destination" && via ? via : null,
        weight_kg: Number(weight),
        pace: speed ? Number(speed) : null,
        min_calories: kcal ? Number(kcal) : null,
        max_minutes: minutes ? Number(minutes) : null,
        target_km: distance ? Number(distance) : null,
        target_minutes: targetTime ? Number(targetTime) : null,
        preferences,
        priority,
      });
      const resolvedMode = p.routes[0]?.activity;
      if (resolvedMode && resolvedMode !== mode) {
        setMode(resolvedMode);
        setSpeed(defaults[resolvedMode]);
      }
      if (p.journey) setJourney(p.journey);
      setSameRoutes(
        !!regenerate &&
          JSON.stringify(p.routes.map((r) => r.geometry)) ===
            JSON.stringify(plan?.routes.map((r) => r.geometry)),
      );
      setPlan(p);
      setHealth(p.mode);
      setChosen(p.ranking.recommended || p.ranking.closest);
      setPriority(p.ranking.goals.priority);
      setDirty(false);
      if (mobile) setPanelOpen(false);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to evaluate this trip.",
      );
      setPlan(null);
      setPanelOpen(true);
    } finally {
      setBusy(false);
    }
  }
  async function rerank(next: Priority) {
    setPriority(next);
    if (!plan || dirty) return;
    setBusy(true);
    setError("");
    try {
      const data = await request<
        Pick<Plan, "ranking" | "routes" | "quests"> & {
          activity: Plan["activity"][number];
        }
      >("/api/recommend", {
        ...plan.ranking.goals,
        priority: next,
        routes: plan.routes,
      });
      setPlan({
        ...plan,
        ...data,
        activity: [...plan.activity, data.activity],
      });
      setChosen(data.ranking.recommended || data.ranking.closest);
    } catch {
      setPriority(priority);
      setError("Unable to update the ranking. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const selectTab = (next: Tab) => {
    setTab(next);
    setPanelOpen(true);
    setSheetHeight(next === "Adventures" ? 53 : 60);
  };
  const Icon = icons[mode];
  const env =
    health === "demo"
      ? "Synthetic demo"
      : health === "offline"
        ? "API offline"
        : health === "connecting"
          ? "Connecting"
          : "Live workspace";
  function flyover() {
    setPreviewRequest((n) => n + 1);
    setPreviewing(true);
    setPanelOpen(false);
  }
  return (
    <div
      className={
        "app" +
        (panelOpen ? " panel-open" : "") +
        (previewing ? " previewing" : "")
      }
    >
      <header className="topbar">
        <a href="#main" className="brand" onClick={() => selectTab("Planner")}>
          <span className="brandmark">
            <Wind size={24} />
          </span>
          Breathe<span>Path</span>
        </a>
        <nav aria-label="Workspace">
          {(["Planner", "Adventures", "Tool activity"] as Tab[]).map((t, i) => {
            const N = [Compass, Flag, Activity][i];
            return (
              <button
                aria-pressed={tab === t && panelOpen}
                className={tab === t && panelOpen ? "active" : ""}
                key={t}
                onClick={() =>
                  tab === t && panelOpen ? setPanelOpen(false) : selectTab(t)
                }
              >
                <N size={16} />
                {t}
              </button>
            );
          })}
        </nav>
        <div className="status">
          <i className={health === "live" ? "green" : ""} />
          {env}
        </div>
        <div className="xp" title="Real workout XP">
          <Trophy size={15} />
          {game.ledger.gps.xp} XP
        </div>
      </header>
      <main id="main">
        <div className="workspace">
          <div className="map-place">
            <MapPin size={14} />
            {plan?.region_label || "San Francisco"}
            <span /> <Icon size={14} />
            {mode}
          </div>
          {!panelOpen && !previewing && (
            <button
              className="open-planner"
              onClick={() => selectTab("Planner")}
            >
              <SlidersHorizontal size={16} /> Planner
            </button>
          )}
          <aside
            className="sidebar"
            hidden={!panelOpen || previewing}
            style={
              { "--sheet-height": sheetHeight + "dvh" } as React.CSSProperties
            }
            aria-label="Workout controls"
          >
            <button
              className="drag-handle"
              aria-label="Resize planning sheet"
              onClick={() => {
                if (!dragged.current) setSheetHeight((n) => (n < 63 ? 78 : 38));
                dragged.current = false;
              }}
              onPointerDown={(e) => {
                dragged.current = false;
                drag.current = { y: e.clientY, height: sheetHeight };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (drag.current && Math.abs(drag.current.y - e.clientY) > 3)
                  dragged.current = true;
                if (drag.current)
                  setSheetHeight(
                    Math.max(
                      22,
                      Math.min(
                        85,
                        drag.current.height +
                          ((drag.current.y - e.clientY) / window.innerHeight) *
                            100,
                      ),
                    ),
                  );
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
              onPointerCancel={() => {
                drag.current = null;
              }}
            >
              <i />
            </button>
            <button
              className="dismiss-panel"
              aria-label="Collapse panel"
              title="Collapse panel"
              onClick={() => setPanelOpen(false)}
            >
              <PanelLeftClose size={16} />
            </button>
            {tab === "Planner" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void evaluate();
                }}
                onChange={() => setDirty(true)}
              >
                <fieldset disabled={busy || gameActive}>
                  <div className="section-heading">
                    <span className="iconbox">
                      <RouteIcon size={19} />
                    </span>
                    <h1>Adventure planner</h1>
                  </div>
                  <div className="label">Activity</div>
                  <div className="activity-grid">
                    {activities.map((a) => {
                      const A = icons[a];
                      return (
                        <button
                          type="button"
                          key={a}
                          aria-pressed={mode === a}
                          onClick={() => changeActivity(a)}
                        >
                          <A size={18} />
                          <span>{a}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="segments">
                    {["destination", "workout"].map((j) => (
                      <button
                        aria-pressed={journey === j}
                        key={j}
                        type="button"
                        onClick={() => {
                          setJourney(j);
                          setDistance(j === "workout" ? distance || "5" : "");
                          setDirty(true);
                        }}
                      >
                        {j === "destination" ? "Destination" : "Workout loop"}
                      </button>
                    ))}
                  </div>
                  <div className="ends">
                    <div>
                      <span className="startdot" />
                      <label>
                        Start
                        <input
                          aria-label="Origin"
                          required
                          maxLength={250}
                          value={origin}
                          onChange={(e) => {
                            setOrigin(e.target.value);
                            setCoord(null);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        title="Use my location as origin"
                        aria-label="Use my location as origin"
                        onClick={() => locate(true)}
                      >
                        <LocateFixed size={16} />
                      </button>
                    </div>
                    {journey === "destination" ? (
                      <div>
                        <MapPin size={15} />
                        <label>
                          Destination
                          <input
                            aria-label="Destination"
                            required
                            value={dest}
                            maxLength={250}
                            onChange={(e) => setDest(e.target.value)}
                          />
                        </label>
                        <button
                          aria-label="Swap endpoints"
                          type="button"
                          disabled={!!coord}
                          onClick={() => {
                            setOrigin(dest);
                            setDest(origin);
                            setDirty(true);
                          }}
                        >
                          <ArrowDownUp size={16} />
                        </button>
                      </div>
                    ) : (
                      <div>
                        <Orbit size={16} />
                        <span>Finish at the starting point</span>
                      </div>
                    )}
                  </div>
                  <div className="distance-control">
                    <label htmlFor="target-distance">Target distance</label>
                    <div className="distance-numeral">
                      {distance ? Number(distance).toFixed(1) : "Any"}{" "}
                      {distance && <small>KM</small>}
                    </div>
                    <input
                      id="target-distance"
                      type="range"
                      min="0"
                      max={Math.max(25, Number(distance) || 0)}
                      step="0.5"
                      value={distance || 0}
                      onChange={(e) =>
                        setDistance(
                          e.target.value === "0" ? "" : e.target.value,
                        )
                      }
                      style={
                        {
                          "--fill":
                            (100 * (Number(distance) || 0)) /
                              Math.max(25, Number(distance) || 0) +
                            "%",
                        } as React.CSSProperties
                      }
                    />
                    <div className="scale">
                      <span>Any</span>
                      <span>{Math.max(25, Number(distance) || 0)} km</span>
                    </div>
                  </div>
                  <button
                    className="settings-toggle"
                    aria-expanded={more}
                    type="button"
                    onClick={() => setMore(!more)}
                  >
                    <SlidersHorizontal size={15} />
                    Workout settings{" "}
                    <small>
                      {weight} kg · {names[priority]}
                    </small>
                    <ChevronDown size={14} />
                  </button>
                  {more && (
                    <div className="advanced">
                      <div className="fieldrow">
                        <label>
                          Weight (kg)
                          <input
                            required
                            type="number"
                            min="25"
                            max="300"
                            value={weight}
                            onChange={(e) => setWeight(e.target.value)}
                          />
                        </label>
                        <label>
                          Pace (min/km)
                          <input
                            type="number"
                            min="2"
                            max="30"
                            step=".1"
                            placeholder="Auto"
                            value={speed}
                            onChange={(e) => setSpeed(e.target.value)}
                          />
                        </label>
                        <label>
                          Duration target (min)
                          <input
                            type="number"
                            min="1"
                            max="600"
                            placeholder="Any"
                            value={targetTime}
                            onChange={(e) => setTargetTime(e.target.value)}
                          />
                        </label>
                        <label>
                          Max time (min)
                          <input
                            type="number"
                            min="1"
                            max="600"
                            placeholder="Any"
                            value={minutes}
                            onChange={(e) => setMinutes(e.target.value)}
                          />
                        </label>
                        <label>
                          Active kcal target
                          <input
                            type="number"
                            min="1"
                            max="5000"
                            placeholder="Any"
                            value={kcal}
                            onChange={(e) => setKcal(e.target.value)}
                          />
                        </label>
                        <label>
                          Distance (km)
                          <input
                            type="number"
                            min=".2"
                            max="150"
                            step=".1"
                            placeholder="Any"
                            value={distance}
                            onChange={(e) => setDistance(e.target.value)}
                          />
                        </label>
                        <label>
                          Elevation
                          <select
                            value={hill}
                            onChange={(e) => setHill(e.target.value)}
                          >
                            <option value="any">Any terrain</option>
                            <option value="flat">≤50 m gain</option>
                            <option value="hilly">Prefer hills</option>
                          </select>
                        </label>
                        <label>
                          Mean US AQI
                          <select
                            value={airLimit}
                            onChange={(e) => setAirLimit(e.target.value)}
                          >
                            <option value="">Any AQI</option>
                            <option value="50">50 or lower</option>
                            <option value="100">100 or lower</option>
                          </select>
                        </label>
                      </div>
                      {journey === "destination" && (
                        <label>
                          Via point
                          <input
                            maxLength={140}
                            placeholder="Optional location"
                            value={via}
                            onChange={(e) => setVia(e.target.value)}
                          />
                        </label>
                      )}
                      <div className="label">Route priority</div>
                      <div className="priority-grid">
                        {priorities.map((p) => {
                          const I = prIcons[p];
                          return (
                            <button
                              type="button"
                              key={p}
                              aria-pressed={p === priority}
                              onClick={() => void rerank(p)}
                            >
                              <I size={13} />
                              {names[p]}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <label className="goals">
                    <span>
                      <Sparkles size={14} /> Workout goals
                    </span>
                    <textarea
                      maxLength={600}
                      value={preferences}
                      placeholder="e.g. Find cleaner air and arrive within 40 minutes"
                      onChange={(e) => setPreferences(e.target.value)}
                    />
                  </label>
                  <button className="primary" disabled={busy} type="submit">
                    {busy ? (
                      <span className="spinner" />
                    ) : (
                      <Navigation size={16} />
                    )}{" "}
                    {busy ? "Evaluating routes" : "Generate Adventure"}
                    <ArrowRight size={15} />
                  </button>
                </fieldset>
              </form>
            ) : tab === "Adventures" ? (
              <>
                <div className="section-heading">
                  <span className="iconbox">
                    <Flag size={19} />
                  </span>
                  <h2>Your adventure</h2>
                </div>
                {quest && route ? (
                  <>
                    <div className="quest-hero">
                      <Trophy size={30} />
                      <small>{route.activity} quest</small>
                      <h2>{quest.title}</h2>
                      <span>{quest.xp} potential XP</span>
                    </div>
                    <p>{quest.narrative}</p>
                    <p className="muted">{quest.criteria}</p>
                    <Pair
                      label="Checkpoint coins"
                      value={String(quest.checkpoints)}
                    />
                    <Pair label="Quest beacon bonus" value="25 XP" />
                    <Pair label="Finish bonus" value="50 XP" />
                    {quest.reason && <p className="note">{quest.reason}</p>}
                    {game.ride ? (
                      <>
                        <b>
                          {game.ride === "demo"
                            ? "Simulated workout"
                            : "GPS workout"}
                        </b>
                        <progress value={game.progress} max="1" />
                        <strong className="pending-xp" key={game.coins}>
                          +
                          {game.coins * 10 +
                            (game.coins > Math.floor(quest.checkpoints / 2)
                              ? 25
                              : 0)}{" "}
                          checkpoint XP
                        </strong>
                        <p>
                          {num(route.metrics.km * game.progress, 2)} km ·{" "}
                          {game.coins}/{quest.checkpoints} coins · ~
                          {num(route.metrics.active * game.progress)} active
                          kcal
                        </p>
                        <button
                          className="secondary"
                          onClick={() => game.stop()}
                        >
                          <Square size={14} /> End workout
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="primary"
                          disabled={!quest.eligible || dirty}
                          onClick={() => game.start("gps")}
                        >
                          <Navigation size={16} /> Start GPS workout
                        </button>
                        <button
                          className="secondary"
                          disabled={!route.geometry.length || dirty}
                          onClick={() => game.start("demo")}
                        >
                          <Play size={15} />{" "}
                          {mode === "cycling" ? "Demo Ride" : "Demo workout"}
                        </button>
                      </>
                    )}
                  </>
                ) : (
                  <p>Generate an adventure to see its quest and checkpoints.</p>
                )}
                {game.message && (
                  <p role="status" className="note">
                    {game.message}
                  </p>
                )}
                <div className="section-line" />
                <h3>Player progress</h3>
                {(["gps", "demo"] as const).map((k) => (
                  <div className="ledger" key={k}>
                    <b>{k === "gps" ? "Real workouts" : "Simulations"}</b>
                    <span>
                      Level {1 + Math.floor(game.ledger[k].xp / 250)} ·{" "}
                      {game.ledger[k].xp} XP
                    </span>
                    <small>
                      {game.ledger[k].completed} completed ·{" "}
                      {game.ledger[k].coins} coins
                    </small>
                    <small>{game.ledger[k].achievements.join(" · ")}</small>
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="section-heading">
                  <span className="iconbox">
                    <Activity size={18} />
                  </span>
                  <h2>Execution log</h2>
                </div>
                <p className="muted">
                  {plan
                    ? plan.engine === "bedrock"
                      ? "Amazon Bedrock Converse"
                      : "Deterministic planner"
                    : "Plan a route to see tool execution."}
                </p>
                {plan?.activity.map((e, i) => (
                  <div className="log" key={i}>
                    <span className={e.status === "done" ? "ok" : ""}>
                      {e.status === "done" ? (
                        <Check size={13} />
                      ) : (
                        <Activity size={13} />
                      )}
                    </span>
                    <div>
                      <b>{e.name.replaceAll("_", " ")}</b>
                      <small>
                        {e.status} · {e.ms} ms
                      </small>
                    </div>
                  </div>
                ))}
                {plan && <p className="note">{plan.ranking.explanation}</p>}
                {plan?.limitations.map((s) => (
                  <p key={s} className="muted">
                    {s}
                  </p>
                ))}
              </>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            {dirty && plan && !busy && (
              <p className="note">
                Inputs changed. Generate an adventure to apply them.
              </p>
            )}
          </aside>
          <RouteMap
            plan={plan}
            route={route}
            mode={mode}
            onPick={pick}
            game={game}
            adventure={tab === "Adventures" || gameActive}
            location={position}
            locate={() => locate()}
            busy={busy}
            previewRequest={previewRequest}
            onPreviewEnd={endPreview}
          />
          {plan && route && !previewing && (
            <AdventureResults
              plan={plan}
              route={route}
              quest={quest}
              onPick={pick}
              onPreview={flyover}
              onRegenerate={() => void evaluate(true)}
              onAdventure={() => selectTab("Adventures")}
              disabled={busy || gameActive || dirty}
              hidden={panelOpen && mobile}
            />
          )}
          {error && !panelOpen && (
            <button
              className="repeat-notice"
              role="alert"
              onClick={() => setPanelOpen(true)}
            >
              {error}
            </button>
          )}
          {sameRoutes && !busy && (
            <button
              className="repeat-notice"
              onClick={() => setSameRoutes(false)}
            >
              Google returned the same available routes. <X size={12} />
            </button>
          )}
          {gameActive && !panelOpen && (
            <button
              className="workout-hud"
              onClick={() => selectTab("Adventures")}
            >
              <Icon size={18} />
              {game.ride === "demo"
                ? "Simulated workout"
                : "GPS workout"} ·{" "}
              {num((route?.metrics.km || 0) * game.progress, 1)} km ·{" "}
              {game.coins} coins
            </button>
          )}
          <a
            className="data-link"
            href="/data.html"
            target="_blank"
            rel="noreferrer"
          >
            Data &amp; terms
          </a>
        </div>
      </main>
      {game.summary && (
        <div className="modal-wrap">
          <section
            className="finish"
            role="dialog"
            aria-modal="true"
            aria-label="Workout complete"
          >
            <div className="award">
              <Trophy size={35} />
            </div>
            <small>
              {game.summary.mode === "demo"
                ? "SIMULATION COMPLETE"
                : "WORKOUT COMPLETE"}
            </small>
            <h2>{game.summary.title}</h2>
            <strong>+{game.summary.xp} XP</strong>
            <p>
              {game.summary.coins} coins · {num(game.summary.km, 1)} km · ~
              {num(game.summary.kcal)} active kcal
            </p>
            <p>
              {game.summary.mode === "demo"
                ? "Saved to your simulation history."
                : "Saved to your real workout history."}
            </p>
            <button autoFocus className="primary" onClick={game.dismiss}>
              Back to adventure <ArrowRight size={15} />
            </button>
          </section>
        </div>
      )}
    </div>
  );
}

# BreathePath

BreathePath is a map-first outdoor workout planner for cycling, running, jogging and walking. Compare real routes by distance, time, estimated energy, elevation and air quality. Preview the route from the map, then follow it with GPS or try a simulation with its own coins and quest progress.

[Open the live Amplify preview](https://preview-db4a--breathepath.amplify.app) · [Deployment guide](DEPLOYMENT.md)

## Screenshots

[Desktop planner](docs/screenshots/desktop.png) · [Mobile results](docs/screenshots/mobile.png) · [Hybrid flyover](docs/screenshots/flyover.png) · [Dark map](docs/screenshots/map-styles.png)

![BreathePath desktop with its map-first planner and route results](docs/screenshots/desktop.png)

## Five-step walkthrough

### 1. Set a 5 km running goal

![The adventure planner set to a 5 km running loop with a cleaner-air preference](docs/screenshots/walkthrough/01-plan.png)

### 2. Compare three live routes

![Three route options with distance, time, estimated calories, AQI and elevation gain](docs/screenshots/walkthrough/02-routes.png)

### 3. Inspect the air quality profile

![The selected route's US AQI chart and Bedrock recommendation](docs/screenshots/walkthrough/03-air-quality.png)

### 4. Follow the simulated quest

![The active simulation and checkpoint coins shown on Google Maps Hybrid imagery](docs/screenshots/walkthrough/04-quest.png)

### 5. View the simulation results

![The completion summary showing 5.1 km, 9 coins and 165 simulation XP](docs/screenshots/walkthrough/05-finish.png)

## Features

- Plan a destination trip or a circular workout using distance, pace, time, energy, elevation and air quality preferences. The planner also accepts natural-language requests.
- Compare route alternatives. Inspect elevation and US AQI profiles, PM2.5 exposure, weather, source timestamps and routing tradeoffs. Regenerate to request a fresh set of routes.
- Switch between Street, Satellite, Hybrid, Terrain and Dark, all rendered by Google Maps. The selected style persists across refreshes.
- Preview a live route in Hybrid or Satellite along its actual path. The flyover shows route progress, upcoming checkpoints and playback controls. Enable **3D camera** in Map layers on supported devices for tilt and heading.
- Follow the route by GPS or simulate the workout. Collect coins and earn quest XP in separate real and simulated progress ledgers.
- Open **Tool activity** for tool executions, goal validation, replanning and deterministic fallback details.

## Architecture

| Layer | Implementation |
| --- | --- |
| Frontend | React, TypeScript and Vite on AWS Amplify Gen 3 Hosting. Google Maps JavaScript API renders the map, routes and layers. |
| API | FastAPI on AWS Lambda behind API Gateway. AWS SAM builds and deploys the ARM64 function, with Mangum adapting the HTTP events. |
| Routing and air quality | Google Geocoding, Routes and Air Quality APIs. Open-Meteo provides weather forecasts and terrain elevation. |
| Planning | Amazon Bedrock Converse selects typed tools. Python calculates comparable metrics, enforces constraints and ranks routes. A deterministic planner handles an unavailable or timed-out model. |
| Workouts | The browser Geolocation API reports GPS progress. Local storage saves aggregate player progress for GPS workouts and simulations separately. |
| Credentials | AWS Secrets Manager supplies the Google server key to Lambda. IAM authorizes Bedrock access. The Maps JavaScript browser key is restricted by API and HTTP referrer. |

## Local development

Use Node 22.12+ and Python 3.13. From the project root, initialize local settings if needed.

```sh
cp -n .env.example .env
cp -n frontend/.env.example frontend/.env
chmod 600 .env frontend/.env
./scripts/dev.sh live
```

Open [the local planner](http://localhost:5173). The local API exposes [health](http://localhost:8000/health) and [interactive schemas](http://localhost:8000/docs). Stop the run script with Ctrl+C.

| Setting | Location | Purpose |
| --- | --- | --- |
| GOOGLE_MAPS_SERVER_KEY | Root .env or deployment secret | Server-side Geocoding, Routes and Air Quality APIs |
| VITE_GOOGLE_MAPS_BROWSER_KEY | frontend/.env | Maps JavaScript API browser key restricted by HTTP referrer |
| VITE_API_BASE_URL | frontend/.env or build environment | API origin, including https:// for the hosted app |
| ALLOWED_ORIGINS | Server environment | Comma-separated frontend origins for CORS |
| BEDROCK_MODEL_ID | Server environment | A Converse model or inference profile with native tool use |
| AWS_REGION | Server environment | AWS region for infrastructure and default Bedrock calls |
| BEDROCK_DEPLOY_MODEL_ID | Server environment, optional | Override the preview's Amazon Nova 2 Lite Bedrock inference profile |
| BEDROCK_REGION | Server environment, optional | Override the local Bedrock region for a regional bearer token |
| AWS_BEARER_TOKEN_BEDROCK | Root .env, local only | Scoped Bedrock API key. Keep it out of browser variables. |
| AWS_PROFILE | Local shell, optional | A standard AWS credential profile for IAM development |
| MAX_SAMPLE_POINTS | Server environment | Maximum samples per route, between 2 and 20 |
| DEMO_MODE | Server environment | Explicit synthetic fixture switch. The run script sets it from its argument. |

Enable billing and the required APIs for the Google project. Allow the local app and the deployed Amplify origin on the browser key. In Google Cloud, restrict the server key to its three backend APIs. Lambda reads the Google server key from Secrets Manager and invokes Bedrock using a scoped execution role. Local bearer-token success depends on the token's issuer region, validity and model permissions.

To check local model access, run `.venv/bin/python scripts/bedrock_probe.py`. The probe invokes Converse twice, checks a native tool request and verifies that the model acknowledged its result. It prints a diagnostic without printing credentials.

### Synthetic demo

Run `./scripts/dev.sh demo` and select **Generate Adventure** for the prefilled Alamo Square ↔ Ferry Building trip. This uses the checked-in fixture for route comparisons, environmental estimates, ranking and quest previews. Google Maps still requires a valid browser key to display its real basemap. Synthetic estimates never produce map geometry, sampled map markers or GPS rewards. **Demo Ride** and **Demo workout** simulate an activity along an actual Google route from a live plan.

## Using the planner

1. Select an activity and either a destination or workout loop. Supply an address or use location permission for the origin.
2. Set weight, pace, distance, calorie or time goals. Enter natural-language preferences and select **Generate Adventure**. Running and jogging duration use the selected pace. A workout loop proposes bounded intermediate waypoints, then evaluates the actual returned path back to the origin.
3. Select a polyline or comparison card to inspect that route. Change a priority to rerank the existing measurements. Edited trip inputs require a new evaluation.
4. Select **Street**, **Satellite**, **Hybrid**, **Terrain** or **Dark** above the map. Open **Map layers** to toggle recommended and alternative routes, the quest beacon, checkpoint coins, bicycle infrastructure, traffic, US AQI and pollution samples independently. Click a sample for its timestamp, pollutant values and nearest available forecast.
5. Open **Adventures** for the selected route. GPS mode collects checkpoints automatically within proximity. Simulation animates the full route and maintains its own XP and achievements. Ending tracking stops the GPS watch. Use controls before starting or once stopped.
6. Open **Tool activity** for executed tool names, durations, status, data limitations and fallback diagnostics.

## Model and data assumptions

- Route geometry is decoded from Google Routes. Walking, running and jogging use pedestrian routing. Park/trail preferences use available route descriptions. The planner cannot independently verify every access restriction, trail surface or sidewalk.
- Samples are spaced by cumulative geometric distance at approximately 500 m up to the configured cap. Nearby sample coordinates share requests within one evaluation. AQI uses the US EPA index. PM2.5 is in µg/m³. Time-weighted means assume constant speed. Exposure sums segment concentration multiplied by minutes for segments with both endpoints present. A partial sum has partial coverage. It is not a measurement of inhaled dose.
- Forecasts use start, midpoint and finish locations at their estimated arrival hours. Elevation gain sums positive changes after median smoothing. These coarse values can miss short hills and local weather changes. [Open-Meteo forecasts](https://open-meteo.com/en/docs) and [elevation documentation](https://open-meteo.com/en/docs/elevation-api).
- Active kcal = (MET − 1) × 3.5 × kg / 200 × minutes. Gross kcal use MET in place of MET − 1. Cycling uses 4.0, 6.8, 8.0, 10.0 and 12.0 MET through the supplied speed bands, and 16.8 MET above 20 mph. Running and walking use corresponding pace categories. Elevation is separate. [Cycling](https://pacompendium.com/bicycling/), [running](https://pacompendium.com/running/) and [walking](https://pacompendium.com/walking/).
- Thresholds for XP eligibility are conservative game rules. Unfavorable or insufficient environmental observations can disable real workout rewards. The route information, the presence of a game checkpoint and missing bike infrastructure provide no safety guarantee.
- Live evaluations remain in memory. The tile proxy bounds coordinates and request rates and sends no-store responses. Only aggregate game progress is saved in browser storage. Provider attributions and usage information are available on the map and in the route details.

## API and checks

| Endpoint | Result |
| --- | --- |
| GET /health | API status, live/demo mode and routing configuration presence |
| POST /api/plan | Evaluated geometry, environmental and energy metrics, recommendation, quest eligibility and tool activity |
| POST /api/recommend | New ranking and constraint status from the supplied evaluation, without provider refetches |
| GET /api/air/tiles/{z}/{x}/{y} | Proxied Google US AQI PNG for valid tile coordinates at zoom 0–16 |

```sh
.venv/bin/python -m pip install pytest
.venv/bin/python -m pytest backend/tests
(cd frontend && npm ci && npm run build && npx playwright test)
```

Run the opt-in browser test with Chrome and a working live deployment, or start the local services with valid Google credentials. The test makes billable provider requests and checks native tiles and attribution, style persistence, desktop and mobile resize, selected routes, overlays, satellite imagery during flyover and workout progress.

```sh
(cd frontend && BREATHEPATH_LIVE_TEST=1 \
  BREATHEPATH_URL=https://preview-db4a--breathepath.amplify.app npx playwright test)
```

The production web artifact is `frontend/dist`. The deployment package includes the Python API and Linux ARM64 dependencies. Local environment files are excluded from both artifacts.

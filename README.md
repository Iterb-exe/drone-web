# Drone Ground Control Station (GCS) — Web

A lightweight, real-time Ground Control Station (GCS) web application designed for wireless telemetry acquisition, live 1:1 metric 3D attitude and altitude visualization, high-frequency time-series plotting, and post-flight mission debriefing for a custom unmanned aerial vehicle (UAV / quadcopter).

The system combines a Node.js telemetry bridge with local SQLite recording and a React dashboard. WebSockets carry live telemetry. The HTTP API serves recorded flights and samples.

---

## 🚀 Architecture Overview

```text
[STM32F411 FC] --(UART2 115200 bps, NDJSON 20 Hz)--> [XIAO ESP32-C3 TX (DRONE)]
                                                               │
                                                   ESP-NOW (2.4 GHz, Ch 1, 11 dBm)
                                                               ▼
[React Dashboard (5173)] <--(WebSocket + HTTP)-- [Node.js Bridge :8080] <--(USB-C Serial)-- [XIAO ESP32-C3 RX (GROUND)]
                                                          │
                                                        SQLite


drone-web/
├── backend/        # Telemetry bridge server (Node.js + SerialPort + WebSockets)
│   ├── src/
│   │   ├── index.ts           # HTTP API and live WebSocket
│   │   ├── serial-source.ts   # GROUND discovery and USB serial reconnect
│   │   ├── mock-source.ts     # Demonstration flight at 20 Hz
│   │   ├── flight-recorder.ts # Session lifecycle and sample buffering
│   │   ├── flight-store.ts    # SQLite schema and queries
│   │   └── history-api.ts     # Read-only flight history
│   ├── package.json
│   └── tsconfig.json
├── frontend/       # Operator cockpit SPA (React 19 + TypeScript + Vite)
│   ├── src/
│   │   ├── components/ # Reusable UI (Layout, RealtimeChart, DroneAttitude3D)
│   │   ├── context/    # TelemetryContext (WS connection, dual-rate throttling)
│   │   ├── data/       # History API client and display formatting
│   │   ├── pages/      # Views (Dashboard, MetricDetail, FlightOverview)
│   │   ├── App.tsx     # Application router configuration
│   │   └── index.css   # Tailwind CSS v4 & uPlot theme rules
│   ├── package.json
│   └── vite.config.ts
├── shared/         # Shared TypeScript types & data contracts
│   ├── types.ts    # Telemetry and flight history types
│   └── telemetry.ts # Runtime validation for received packets
└── package.json    # Root process orchestrator (concurrently)
```

### Technology Stack

- **Hardware Telemetry Link:** STM32F411 flight controller (USART2, 115200 bps 8N1, DMA) → 2× Seeed Studio XIAO ESP32-C3 wireless bridge operating over ESP-NOW (Channel 1, TX power limited to 11 dBm for 2.4 GHz ExpressLRS coexistence) → USB-C Serial CDC.
- **Backend:** Node.js, TypeScript, `ws`, `serialport`, `@serialport/parser-readline`, built-in `node:sqlite`, and `tsx`.
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, `react-router-dom`, `lucide-react`, uPlot (high-frequency Canvas plotting), Three.js / `@react-three/fiber` & `@react-three/drei` (true 1:1 metric scale 3D attitude & AGL altitude indicator).

### Key Architectural Features

- **Mobile-First Design:** Responsive layout adapting fluidly from smartphones and tablets to wide multi-monitor desktop stations.
- **Dual-Rate Telemetry Stream:** High-frequency 20 Hz (50 ms) data pump dedicated to canvas charts and 60 FPS 3D interpolation, coupled with a 2.5 Hz (400 ms) throttled state for jitter-free textual metric readouts.
- **Auto-Detecting Hardware Bridge:** Finds the GROUND receiver by USB serial/MAC (`146393BCF8F0`), or uses the only device with Espressif VID `303a`. Set `SERIAL_PORT` when discovery is ambiguous. USB serial and browser WebSocket connections recover automatically.
- **True 1:1 Metric 3D Visualization (50 cm × 50 cm × 50 cm):** Procedural X-frame quadcopter scaled to 0.5 m dimensions in a true 1:1 metric coordinate space (1 unit = 1 m). Features shortest-path angular interpolation (`atan2` wrap-around safe across 359° → 0°), a vertical 1 m / 5 m altitude ruler, dynamic camera tracking, and full-column overview mode.
- **Interactive Flight Replay (Timeline Scrubber):** Full post-flight 3D reconstruction with Play/Pause/Speed (1×, 2×, 5×) controls and non-blocking synchronized crosshairs across historical uPlot charts.
- **Shared Contract:** Zero-overhead type sharing across backend and frontend via `shared/types.ts`.

## 📡 Telemetry Protocol Contract

Both frontend and backend rely on the strict single source of truth defined in `shared/types.ts`:

```typescript
export interface TelemetryPacket {
  timestampMs: number; // Elapsed flight controller uptime (ms)
  roll: number; // Attitude roll in degrees (-180 to 180)
  pitch: number; // Attitude pitch in degrees (-90 to 90)
  yaw: number; // Attitude yaw in degrees (0 to 360)
  altitude: number; // Barometric altitude in meters (AGL)
  batteryVoltage: number; // 4S LiPo battery pack voltage (14.0 V - 16.8 V)
  isArmed: boolean; // Motor arm state
  failsafe: boolean; // Active failsafe emergency flag
}
```

### Wire Format (NDJSON over UART / ESP-NOW)

The hardware protocol describes one newline-terminated JSON object per frame at **20 Hz (every 50 ms)**. The value of `timestampMs` is controller uptime in milliseconds. Use a single line on the wire, with numeric readings and JSON booleans for both flags.

```json
{
  "timestampMs": 12345,
  "roll": 1.25,
  "pitch": -0.5,
  "yaw": 90.0,
  "altitude": 1.4,
  "batteryVoltage": 15.85,
  "isArmed": true,
  "failsafe": false
}
```

The parser ignores diagnostics starting with `#` and rejects incomplete or invalid packets. Packets may include `position` with local offsets `eastM` and `northM` in metres from takeoff. The simulator supplies these offsets. The history API adds `elapsedMs`, starting at zero for each recording, and `seq` for stable sample pagination.

## 📋 Prerequisites

Ensure the following tools are installed on your development machine:

- **Node.js:** 24 LTS (verified on v24.15.0)
- **npm:** the version shipped with Node.js
- **Git**
- **Linux serial permissions** (for live ESP32-C3 USB access without `sudo`):

  ```bash
  sudo usermod -aG dialout "$USER"
  # Log out and back in for the group change to take effect
  ```

Verify your environment versions:

```bash
node -v
npm -v
git --version
```

## 🛠️ Step-by-Step Installation

### 1. Clone the Repository

Using SSH (recommended on Linux/macOS):

```bash
git clone git@github.com:Iterb-exe/drone-web.git
cd drone-web
```

Using HTTPS (recommended on Windows):

```bash
git clone https://github.com/Iterb-exe/drone-web.git
cd drone-web
```

### 2. Install Dependencies

Because the project uses independent `package.json` manifests for root orchestration, backend, and frontend, install dependencies across all three layers:

```bash
# 1. Install root dependencies (concurrently orchestrator)
npm ci

# 2. Install backend dependencies
npm ci --prefix backend

# 3. Install frontend dependencies
npm ci --prefix frontend
```

## ▶️ Running the Application

From the root `drone-web` directory, choose the telemetry input mode:

### 1. Live Hardware Mode (Default — XIAO ESP32-C3 via USB-C)

Connect the GROUND XIAO ESP32-C3 receiver over USB-C and run:

```bash
npm run dev
```

To explicitly override the detected serial port:

```bash
SERIAL_PORT=/dev/ttyACM0 npm run dev
```

PowerShell:

```powershell
$env:SERIAL_PORT = 'COM5'
npm run dev
```

### 2. Mock Telemetry Mode (No Hardware Required)

For UI, 3D, or charting development without the ESP32-C3 link:

```bash
TELEMETRY_MODE=mock npm run dev
```

PowerShell:

```powershell
$env:TELEMETRY_MODE = 'mock'
npm run dev
```

The demo records one simulated circuit per backend start, with takeoff, horizontal motion, and landing. It then streams disarmed telemetry. History requests show flights from the active input mode.

Both modes launch the full stack concurrently:

- **Backend Bridge:** listens on `127.0.0.1:8080`. Use `WS_PORT` to change the backend port.
- **Frontend Dashboard:** open `http://localhost:5173`. Vite proxies `/api` and `/telemetry` to the backend. If serving the production build separately, route both paths to the backend on the same origin and enable WebSocket upgrade for `/telemetry`.

### Flight recordings

The default database is `backend/data/flights.sqlite`. Set `FLIGHTS_DB_PATH` to use a different local file. Run one backend process per database.

- Recording begins on arming. A first observed packet that is already armed starts a partial recording. The first valid disarmed packet is included in the session.
- `TELEMETRY_TIMEOUT_MS` defaults to 5000 ms. The dashboard marks live telemetry as stale after 2000 ms. The backend keeps the session open until the recording timeout and then closes it at the last accepted sample. A confirmed rollback of the controller clock starts a new stream. Duplicate timestamps and short backward steps are ignored. The wire format currently carries no boot or packet sequence identifier.
- Samples are committed in short batches. On restart, the backend closes an interrupted session at its last committed sample. The history indicates the end reason and whether an observed sample reported failsafe.
- The replay and charts use elapsed sample time. The 3D player draws a route when position samples are available. Gaps longer than 250 ms break the route line and the replay charts.

| HTTP endpoint | Result |
|---|---|
| `GET /api/flights?sortBy=id&direction=desc&limit=25` | Completed recordings. Sort by numeric ID, start date (`date`), or duration (`duration`), in `asc` or `desc` order. Pass `nextBeforeId` as `beforeId` with the same sort to load the next page. |
| `GET /api/flights/:id` | Recording summary and statistics. |
| `GET /api/flights/:id/samples?afterSeq=…&limit=2000` | Ordered sample page. Follow `nextAfterSeq` until it is `null`. |

### Local verification

```sh
npm test
npm run lint --prefix frontend
npm run build --prefix frontend
```

## 🌟 Current Capabilities

The station operates in both **Live Hardware Mode (ESP-NOW / USB Serial)** and **Mock Telemetry Mode**:

- **Live Telemetry Bridge:** Receives NDJSON through the USB serial port of the XIAO GROUND receiver, validates packets and broadcasts them over WebSockets.
- **Live HUD Dashboard (`/`):** Instant overview of battery status (4S LiPo), barometric height, IMU attitude angles, armed/failsafe status flags, and a live 3D orientation/elevation viewport.
- **1:1 Metric 3D Attitude & Altitude Indicator (`DroneAttitude3D`):** Real-time 60 FPS interpolated quadcopter model (50 cm × 50 cm × 50 cm envelope) moving in true 1:1 metric elevation (1 unit = 1 m) alongside a vertical 1 m / 5 m graduated altitude mast, shortest-path Yaw interpolation, camera follow/column modes, and a 50 cm wireframe bounding box toggle.
- **Responsive Flight Log Table:** Overview of previous flight sessions (start time, end time, total duration, and completion status) formatted for both mobile cards and desktop tables.
- **Deep Metric Views (`/metric/:metricId`):** Dedicated real-time 20 Hz uPlot charts for individual flight parameters with live summary strips (current, min, and max values).
- **Post-Flight Analysis & 3D Replay (`/flight/:flightId`):** Mission debriefing view featuring an interactive timeline scrubber, 3D flight playback (1× / 2× / 5×), aggregated session statistics, and click-to-seek synchronized historical charts.

## 🔧 Troubleshooting & Common Issues

### 1. Permission denied or Resource busy on `/dev/ttyACM0` (Linux)

- Ensure your user belongs to the `dialout` group (`groups`) and re-login after running `sudo usermod -aG dialout "$USER"`.
- Make sure no serial monitor (`arduino-cli monitor`, `tio`, `screen`, Arduino IDE) is currently holding the port open.

### 2. The dashboard keeps reconnecting

- Check the terminal to ensure the backend is running. Confirm the Vite process uses the same `WS_PORT`.
- If the dashboard is waiting for telemetry, check the GROUND port and the serial input.

### 3. TypeScript Import Errors in Browser (does not provide an export named...)

- When importing interfaces from `shared/types.ts` into frontend files, always use explicit type-only import syntax:

  ```typescript
  import type { TelemetryPacket } from "../../shared/types";
  ```

  This ensures the Vite compiler strips the interface completely during bundling, avoiding runtime module resolution errors.

## 🗺️ Development Roadmap

- [x] Monorepo scaffold with concurrent development pipeline.
- [x] High-frequency WebSocket telemetry bridge with mock packet generator.
- [x] Responsive Mobile-First HUD cards for live flight metrics.
- [x] Real-time 20 Hz time-series charts using uPlot with dual-rate UI throttling.
- [x] Multi-view routing (`/`, `/metric/:metricId`, `/flight/:flightId`) via `react-router-dom`.
- [x] Flight session history debriefing interface with min/max/average metrics.
- [x] True 1:1 metric 3D attitude & AGL altitude visualization utilizing `@react-three/fiber` (50 cm quadcopter + historical timeline replay).
- [x] Node.js `serialport` receiver for the GROUND end of the UART / ESP-NOW link.
- [x] Persistent SQLite recording with flight history and replay.
- [x] Automatic browser WebSocket reconnect.
- [ ] Verify the end-to-end STM32F411 → ESP-NOW → USB serial path on the hardware and capture representative frames.

## 📄 License

This project is developed as part of an engineering diploma thesis. All rights reserved.

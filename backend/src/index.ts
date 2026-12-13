import { createServer } from "node:http";
import { resolve } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import type { TelemetryPacket, TelemetrySource } from "../../shared/types";
import { FlightStore } from "./flight-store";
import { DEFAULT_TELEMETRY_TIMEOUT_MS, FlightRecorder } from "./flight-recorder";
import { historyApi } from "./history-api";
import { startMockSource } from "./mock-source";
import { startSerialSource } from "./serial-source";

const port = readInteger("WS_PORT", 8080, 1, 65535);
const timeoutMs = readInteger("TELEMETRY_TIMEOUT_MS", DEFAULT_TELEMETRY_TIMEOUT_MS, 100, 2_147_483_647);
const mode = (process.env.TELEMETRY_MODE ?? "serial").toLowerCase();
if (mode !== "serial" && mode !== "mock") throw new Error("TELEMETRY_MODE musi mieć wartość serial lub mock.");

const source: TelemetrySource = mode;
const path = process.env.FLIGHTS_DB_PATH
  ? resolve(process.env.FLIGHTS_DB_PATH)
  : resolve(__dirname, "../data", "flights.sqlite");
const store = new FlightStore(path);
const recorder = new FlightRecorder(store, source, timeoutMs);
const server = createServer(historyApi(store, source));
const wss = new WebSocketServer({ noServer: true });

let recordingAvailable = true;
let packetCount = 0;
let stopSource: (() => void) | undefined;
let recorderTimer: NodeJS.Timeout | undefined;
let diagnosticsTimer: NodeJS.Timeout | undefined;
let stopping = false;

function readInteger(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} musi być liczbą całkowitą z zakresu ${min}–${max}.`);
  }
  return value;
}

function recordingError(error: unknown): void {
  recordingAvailable = false;
  console.error("[SQLite] Rejestracja zatrzymana. Podgląd działa dalej. Sprawdź bazę i zrestartuj backend.", error);
}

function publish(packet: TelemetryPacket): void {
  packetCount++;
  if (wss.clients.size === 0) return;

  const payload = JSON.stringify(packet);
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (client.bufferedAmount > 512 * 1024) client.terminate();
    else client.send(payload);
  }
}

function onPacket(packet: TelemetryPacket): void {
  let packets = [packet];
  if (recordingAvailable) {
    try {
      packets = recorder.ingest(packet);
    } catch (error) {
      recordingError(error);
    }
  }
  packets.forEach(publish);
}

server.on("upgrade", (request, socket, head) => {
  if (request.url !== "/telemetry" && request.url !== "/") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (client) => wss.emit("connection", client, request));
});
wss.on("connection", (client) => {
  client.on("error", (error) => console.warn("[WebSocket]", error.message));
});

server.on("error", (error) => {
  console.error("[Backend]", error);
  process.exitCode = 1;
  shutdown();
});

server.listen(port, "127.0.0.1", () => {
  try {
    store.recoverOpenFlights(source);
  } catch (error) {
    recordingError(error);
  }

  stopSource = source === "mock" ? startMockSource(onPacket) : startSerialSource(onPacket);
  recorderTimer = setInterval(() => {
    if (!recordingAvailable) return;
    try {
      recorder.tick();
    } catch (error) {
      recordingError(error);
    }
  }, 50);
  diagnosticsTimer = setInterval(() => {
    console.log(`[Telemetria] ${(packetCount / 2).toFixed(1)} Hz | UI: ${wss.clients.size} | SQLite: ${recordingAvailable ? "OK" : "błąd"}`);
    packetCount = 0;
  }, 2000);

  console.log(`[Backend] http://127.0.0.1:${port} | tryb: ${source} | SQLite: ${path}`);
});

function shutdown(): void {
  if (stopping) return;
  stopping = true;
  stopSource?.();
  clearInterval(recorderTimer);
  clearInterval(diagnosticsTimer);

  if (recordingAvailable) {
    try {
      recorder.tick();
      recorder.finish("backend_shutdown");
    } catch (error) {
      recordingError(error);
      process.exitCode = 1;
    }
  }
  for (const client of wss.clients) client.terminate();
  wss.close();
  server.close(() => store.close());
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

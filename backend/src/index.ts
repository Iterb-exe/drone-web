import { WebSocketServer, WebSocket } from "ws";
import { SerialPort } from "serialport";
import { ReadlineParser } from "@serialport/parser-readline";
import type { TelemetryPacket } from "../../shared/types";

const WS_PORT = Number(process.env.WS_PORT ?? 8080);
const MODE = (process.env.TELEMETRY_MODE ?? "serial").toLowerCase(); // 'serial' | 'mock'
const EXPLICIT_SERIAL_PORT = process.env.SERIAL_PORT; // opcjonalne nadpisanie, np. /dev/ttyACM0
const BAUD_RATE = 115200;

// MAC Twojej płytki GROUND (pozwala odróżnić GROUND od DRONE, gdy obie są wpięte do laptopa)
const GROUND_MAC_NORM = "146393BCF8F0";
const ESPRESSIF_VID = "303a";

const wss = new WebSocketServer({ port: WS_PORT });
console.log(
  `[Backend] Stacja naziemna nasłuchuje na ws://localhost:${WS_PORT} (tryb: ${MODE})`,
);

let packetsInWindow = 0;
let lastPacket: TelemetryPacket | null = null;

function broadcast(packet: TelemetryPacket): void {
  packetsInWindow++;
  lastPacket = packet;

  if (wss.clients.size === 0) return;
  const payload = JSON.stringify(packet);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function parseTelemetryLine(rawLine: string): TelemetryPacket | null {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;

  try {
    const d = JSON.parse(line);
    if (
      typeof d.timestampMs !== "number" ||
      typeof d.roll !== "number" ||
      typeof d.pitch !== "number" ||
      typeof d.yaw !== "number" ||
      typeof d.altitude !== "number" ||
      typeof d.batteryVoltage !== "number"
    ) {
      return null;
    }

    return {
      timestampMs: d.timestampMs,
      roll: d.roll,
      pitch: d.pitch,
      yaw: d.yaw,
      altitude: d.altitude,
      batteryVoltage: d.batteryVoltage,
      isArmed: Boolean(d.isArmed),
      failsafe: Boolean(d.failsafe),
    };
  } catch {
    // Odrzucamy ewentualną urwaną pierwszą ramkę po podpięciu kabla
    return null;
  }
}

async function resolveGroundPort(): Promise<string | null> {
  if (EXPLICIT_SERIAL_PORT) return EXPLICIT_SERIAL_PORT;

  const ports = await SerialPort.list();

  // 1. Szukamy dokładnie płytki GROUND po numerze seryjnym USB (MAC bez dwukropków)
  const exactGround = ports.find((p) => {
    const sn = (p.serialNumber ?? "").replace(/[:-]/g, "").toUpperCase();
    return sn.includes(GROUND_MAC_NORM);
  });
  if (exactGround) return exactGround.path;

  // 2. Fallback: dowolne urządzenie Espressif USB-Serial/JTAG (np. gdybyście kiedyś podmienili płytkę)
  const anyEsp = ports.find(
    (p) => (p.vendorId ?? "").toLowerCase() === ESPRESSIF_VID,
  );
  return anyEsp ? anyEsp.path : null;
}

function startSerialBridge(): void {
  let activePort: SerialPort | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  const scheduleRetry = () => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, 2000);
  };

  const connect = async () => {
    const portPath = await resolveGroundPort();
    if (!portPath) {
      console.log(
        "[Serial] Oczekiwanie na podłączenie XIAO ESP32-C3 (GROUND)...",
      );
      scheduleRetry();
      return;
    }

    const port = new SerialPort({
      path: portPath,
      baudRate: BAUD_RATE,
      autoOpen: false,
    });
    activePort = port;

    const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));
    parser.on("data", (line: string) => {
      const pkt = parseTelemetryLine(line);
      if (pkt) broadcast(pkt);
    });

    port.on("open", () => {
      console.log(
        `[Serial] Połączono z XIAO GROUND na ${portPath} (${BAUD_RATE} bps)`,
      );
    });

    port.on("close", () => {
      console.warn(
        `[Serial] Rozłączono ${portPath}. Próba ponownego połączenia za 2 s...`,
      );
      activePort = null;
      scheduleRetry();
    });

    port.on("error", (err) => {
      console.error(`[Serial] Błąd portu ${portPath}: ${err.message}`);
      if (port.isOpen) port.close();
      else scheduleRetry();
    });

    port.open((err) => {
      if (err) {
        console.warn(
          `[Serial] Nie można otworzyć ${portPath}: ${err.message}. Ponawiam za 2 s...`,
        );
        activePort = null;
        scheduleRetry();
      }
    });
  };

  void connect();

  process.on("SIGINT", () => {
    if (retryTimer) clearTimeout(retryTimer);
    if (activePort?.isOpen) activePort.close();
    wss.close();
    process.exit(0);
  });
}

function startMockGenerator(): void {
  console.log("[Mock] Uruchomiono syntetyczny generator telemetrii (20 Hz)");
  let t = 0;

  setInterval(() => {
    t += 0.05;
    broadcast({
      timestampMs: Math.floor(t * 1000),
      roll: Number((Math.sin(t) * 15).toFixed(2)),
      pitch: Number((Math.cos(t * 0.8) * 10).toFixed(2)),
      yaw: Number(((t * 10) % 360).toFixed(2)),
      altitude: Number(Math.max(0, Math.sin(t * 0.3) * 5 + 5).toFixed(2)),
      batteryVoltage: Number(Math.max(13.8, 16.4 - t * 0.005).toFixed(2)),
      isArmed: true,
      failsafe: false,
    });
  }, 50);
}

// Diagnostyka w terminalu co 2 s (realne Hz zamiast spamu 20 linii/s)
setInterval(() => {
  const hz = (packetsInWindow / 2).toFixed(1);
  packetsInWindow = 0;
  if (lastPacket) {
    console.log(
      `[Backend] ${hz} Hz | UI: ${wss.clients.size} | ` +
        `R:${lastPacket.roll.toFixed(1)}° P:${lastPacket.pitch.toFixed(1)}° Y:${lastPacket.yaw.toFixed(0)}° | ` +
        `ALT:${lastPacket.altitude.toFixed(2)}m | BAT:${lastPacket.batteryVoltage.toFixed(2)}V`,
    );
  }
}, 2000);

wss.on("connection", (ws) => {
  console.log("[Backend] Podłączono klienta UI (React)");
  ws.on("close", () => console.log("[Backend] Rozłączono klienta UI"));
});

if (MODE === "mock") {
  startMockGenerator();
} else {
  startSerialBridge();
}

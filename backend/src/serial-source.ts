import { SerialPort } from "serialport";
import { ReadlineParser } from "@serialport/parser-readline";
import { parseTelemetryLine } from "../../shared/telemetry";
import type { TelemetryPacket } from "../../shared/types";

const GROUND_MAC = "146393BCF8F0";
const ESPRESSIF_VID = "303a";
const BAUD_RATE = 115200;
const RETRY_MS = 2000;
const RAD2DEG = 180 / Math.PI;
const MPU6050_GYRO_LSB_PER_DPS = 131; // ±250 °/s w drone/firmware/Mpu6050.cpp

export interface T1ParserState {
  lastUptimeMs?: number;
  integratedYawDeg: number;
}

export function parseT1CsvLine(
  rawLine: string,
  state: T1ParserState,
): TelemetryPacket | null {
  const line = rawLine.trim();
  if (!line.startsWith("T1,")) return null;

  // Format: T1,uptime_ms,imu_ok,ax,ay,az,gx,gy,gz,dshot_cmd,ready
  const parts = line.split(",");
  if (parts.length !== 11) return null;

  const nums = parts.slice(1).map(Number);
  if (nums.some((value) => !Number.isFinite(value))) return null;

  const [uptimeMs, imuOk, axRaw, ayRaw, azRaw, , , gzRaw, , ready] = nums;
  if (!Number.isSafeInteger(uptimeMs) || uptimeMs < 0) return null;

  let roll = 0;
  let pitch = 0;

  if (imuOk === 1 && (axRaw !== 0 || ayRaw !== 0 || azRaw !== 0)) {
    pitch = Math.atan2(-axRaw, Math.hypot(ayRaw, azRaw)) * RAD2DEG;
    roll = Math.atan2(ayRaw, azRaw) * RAD2DEG;

    if (state.lastUptimeMs !== undefined) {
      const dtSec = (uptimeMs - state.lastUptimeMs) / 1000;
      if (dtSec > 0 && dtSec < 0.5) {
        const gzDps = gzRaw / MPU6050_GYRO_LSB_PER_DPS;
        state.integratedYawDeg =
          (state.integratedYawDeg + gzDps * dtSec + 360) % 360;
      } else if (dtSec < 0) {
        state.integratedYawDeg = 0;
      }
    }
    state.lastUptimeMs = uptimeMs;
  }

  return {
    timestampMs: uptimeMs,
    roll: Number(roll.toFixed(2)),
    pitch: Number(pitch.toFixed(2)),
    yaw: Number(state.integratedYawDeg.toFixed(2)),
    altitude: 0,
    batteryVoltage: 0,
    isArmed: ready === 1,
    failsafe: false,
  };
}

async function resolveGroundPort(
  explicitPort?: string,
): Promise<string | undefined> {
  if (explicitPort) return explicitPort;

  const ports = await SerialPort.list();
  const ground = ports.find((port) =>
    (port.serialNumber ?? "")
      .replace(/[:-]/g, "")
      .toUpperCase()
      .includes(GROUND_MAC),
  );
  if (ground) return ground.path;

  const candidates = ports.filter(
    (port) => port.vendorId?.toLowerCase() === ESPRESSIF_VID,
  );
  if (candidates.length > 1) {
    console.warn(
      "[Serial] Wykryto kilka urządzeń Espressif. Wskaż GROUND w SERIAL_PORT.",
    );
  }
  return candidates.length === 1 ? candidates[0].path : undefined;
}

export function startSerialSource(
  onPacket: (packet: TelemetryPacket) => void,
): () => void {
  let activePort: SerialPort | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let stopped = false;

  function scheduleRetry(): void {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void connect();
    }, RETRY_MS);
  }

  async function connect(): Promise<void> {
    try {
      const path = await resolveGroundPort(process.env.SERIAL_PORT);
      if (stopped) return;
      if (!path) {
        console.log("[Serial] Oczekiwanie na odbiornik XIAO GROUND.");
        scheduleRetry();
        return;
      }

      const port = new SerialPort({
        path,
        baudRate: BAUD_RATE,
        autoOpen: false,
      });
      activePort = port;
      const t1State: T1ParserState = { integratedYawDeg: 0 };
      const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));
      parser.on("data", (line: string) => {
        if (stopped || activePort !== port) return;
        const packet =
          parseT1CsvLine(line, t1State) ?? parseTelemetryLine(line);
        if (packet) onPacket(packet);
      });

      function disconnect(): void {
        if (activePort !== port) return;
        activePort = undefined;
        port.unpipe(parser);
        parser.destroy();
        scheduleRetry();
      }

      port.on("close", disconnect);
      port.on("error", (error) => {
        console.warn(`[Serial] ${path}: ${error.message}`);
        if (port.isOpen) port.close();
        else disconnect();
      });
      port.open((error) => {
        if (error) {
          console.warn(`[Serial] Nie można otworzyć ${path}: ${error.message}`);
          disconnect();
        } else if (stopped) {
          port.close();
        } else {
          console.log(
            `[Serial] Połączono z XIAO GROUND na ${path} (${BAUD_RATE} bps).`,
          );
        }
      });
    } catch (error) {
      console.warn("[Serial] Nie udało się wykryć portu.", error);
      scheduleRetry();
    }
  }

  void connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    if (activePort?.isOpen) activePort.close();
  };
}

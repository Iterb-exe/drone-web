import { SerialPort } from "serialport";
import { ReadlineParser } from "@serialport/parser-readline";
import { parseTelemetryLine } from "../../shared/telemetry";
import type { TelemetryPacket } from "../../shared/types";

const GROUND_MAC = "146393BCF8F0";
const ESPRESSIF_VID = "303a";
const BAUD_RATE = 115200;
const RETRY_MS = 2000;

async function resolveGroundPort(explicitPort?: string): Promise<string | undefined> {
  if (explicitPort) return explicitPort;

  const ports = await SerialPort.list();
  const ground = ports.find((port) =>
    (port.serialNumber ?? "").replace(/[:-]/g, "").toUpperCase().includes(GROUND_MAC),
  );
  if (ground) return ground.path;

  const candidates = ports.filter((port) => port.vendorId?.toLowerCase() === ESPRESSIF_VID);
  if (candidates.length > 1) {
    console.warn("[Serial] Wykryto kilka urządzeń Espressif. Wskaż GROUND w SERIAL_PORT.");
  }
  return candidates.length === 1 ? candidates[0].path : undefined;
}

export function startSerialSource(onPacket: (packet: TelemetryPacket) => void): () => void {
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

      const port = new SerialPort({ path, baudRate: BAUD_RATE, autoOpen: false });
      activePort = port;
      const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));
      parser.on("data", (line: string) => {
        if (stopped || activePort !== port) return;
        const packet = parseTelemetryLine(line);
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
          console.log(`[Serial] Połączono z XIAO GROUND na ${path} (${BAUD_RATE} bps).`);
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

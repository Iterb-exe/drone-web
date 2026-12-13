import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { TelemetryPacket } from "../../../shared/types";
import { parseTelemetryLine } from "../../../shared/telemetry";
import { TelemetryContext, type PacketListener, type TelemetryContextType } from "./useTelemetry";

const MAX_HISTORY_POINTS = 200; // 200 pakietów * 50 ms = 10 sekund historii na wykresie
const UI_THROTTLE_MS = 400;     // Aktualizacja tekstu w UI co 400 ms (2.5 raza na sekundę)
const STALE_AFTER_MS = 2000;
const INITIAL_RETRY_MS = 500;
const MAX_RETRY_MS = 10_000;

export function TelemetryProvider({ children }: { children: ReactNode }) {
  const [displayTelemetry, setDisplayTelemetry] = useState<TelemetryPacket | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<TelemetryContextType["connectionStatus"]>("connecting");
  const [telemetryFresh, setTelemetryFresh] = useState(false);

  const historyRef = useRef<TelemetryPacket[]>([]);
  const listenersRef = useRef<Set<PacketListener>>(new Set());

  useEffect(() => {
    const url = new URL("/telemetry", window.location.href);
    url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    let activeSocket: WebSocket | undefined;
    let retryTimer: ReturnType<typeof setTimeout>;
    let retryMs = INITIAL_RETRY_MS;
    let disposed = false;
    let lastPacketAt: number | undefined;
    let lastUiUpdate = -Infinity;

    function notifyCharts(): void {
      listenersRef.current.forEach((listener) => listener(historyRef.current));
    }

    function clearTelemetry(): void {
      lastPacketAt = undefined;
      lastUiUpdate = -Infinity;
      historyRef.current = [];
      setTelemetryFresh(false);
      setDisplayTelemetry(null);
      notifyCharts();
    }

    function connect(): void {
      if (disposed) return;
      const ws = new WebSocket(url);
      activeSocket = ws;
      ws.onopen = () => {
        retryMs = INITIAL_RETRY_MS;
        setConnectionStatus("connected");
      };
      ws.onerror = () => ws.close();
      ws.onclose = () => {
        activeSocket = undefined;
        clearTelemetry();
        setConnectionStatus("reconnecting");
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      };
      ws.onmessage = ({ data }) => {
        if (typeof data !== "string") return;
        const packet = parseTelemetryLine(data);
        if (!packet) return;

        const now = performance.now();
        if (lastPacketAt !== undefined && now - lastPacketAt >= STALE_AFTER_MS) clearTelemetry();
        const previous = historyRef.current.at(-1);
        if (previous?.timestampMs === packet.timestampMs) return;
        if (previous && packet.timestampMs < previous.timestampMs) clearTelemetry();

        if (lastPacketAt === undefined) setTelemetryFresh(true);
        lastPacketAt = now;
        historyRef.current.push(packet);
        if (historyRef.current.length > MAX_HISTORY_POINTS) historyRef.current.shift();
        notifyCharts();

        if (now - lastUiUpdate >= UI_THROTTLE_MS) {
          lastUiUpdate = now;
          setDisplayTelemetry(packet);
        }
      };
    }

    retryTimer = setTimeout(connect, 0);
    const staleTimer = setInterval(() => {
      if (lastPacketAt !== undefined && performance.now() - lastPacketAt >= STALE_AFTER_MS) {
        clearTelemetry();
      }
    }, 250);
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      clearInterval(staleTimer);
      if (activeSocket) {
        activeSocket.onopen = activeSocket.onclose = activeSocket.onerror = activeSocket.onmessage = null;
        activeSocket.close();
      }
    };
  }, []);

  const getHistory = useCallback(() => historyRef.current, []);

  const subscribeChart = useCallback((listener: PacketListener) => {
    const listeners = listenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return (
    <TelemetryContext.Provider
      value={{ displayTelemetry, connectionStatus, telemetryFresh, getHistory, subscribeChart }}
    >
      {children}
    </TelemetryContext.Provider>
  );
}

import { createContext, useContext } from "react";
import type { TelemetryPacket } from "../../../shared/types";

export type PacketListener = (history: TelemetryPacket[]) => void;

export interface TelemetryContextType {
  displayTelemetry: TelemetryPacket | null;
  connectionStatus: "connecting" | "connected" | "reconnecting";
  telemetryFresh: boolean;
  getHistory: () => TelemetryPacket[];
  subscribeChart: (listener: PacketListener) => () => void;
}

export const TelemetryContext = createContext<TelemetryContextType | null>(null);

export function useTelemetry() {
  const context = useContext(TelemetryContext);
  if (!context) throw new Error("useTelemetry musi być użyty wewnątrz TelemetryProvider");
  return context;
}

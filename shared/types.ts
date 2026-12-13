export interface HorizontalPosition {
  eastM: number;
  northM: number;
}

export interface TelemetryPacket {
  timestampMs: number;     // Milisekundy od uruchomienia kontrolera
  roll: number;            // Kąt w stopniach (-180 do 180)
  pitch: number;           // Kąt w stopniach (-90 do 90)
  yaw: number;             // Kąt w stopniach (0 do 360)
  altitude: number;        // Wysokość w metrach
  batteryVoltage: number;  // Napięcie pakietu w woltach (np. 14.0 - 16.8)
  isArmed: boolean;        // Stan uzbrojenia silników
  failsafe: boolean;       // Flaga procedury awaryjnej
  position?: HorizontalPosition; // Lokalne przesunięcie w metrach od punktu startu
}

export type TelemetrySource = "serial" | "mock";

export type FlightEndReason =
  | "disarmed"
  | "telemetry_timeout"
  | "clock_reset"
  | "backend_shutdown"
  | "backend_restart";

export interface FlightStats {
  avgAltitude: number;
  maxAltitude: number;
  startVoltage: number;
  endVoltage: number;
  minVoltage: number;
  avgVoltage: number;
  maxRoll: number;
  maxPitch: number;
  avgRoll: number;
  avgPitch: number;
}

export interface FlightSummary {
  id: string;
  source: TelemetrySource;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  partialStart: boolean;
  endReason: FlightEndReason;
  hadFailsafe: boolean;
  sampleCount: number;
}

export interface FlightDetails extends FlightSummary {
  stats: FlightStats;
}

export interface FlightSample extends TelemetryPacket {
  seq: number;
  elapsedMs: number;
}

export interface FlightPage {
  flights: FlightSummary[];
  nextBeforeId: string | null;
}

export interface FlightSort {
  by: "id" | "date" | "duration";
  direction: "asc" | "desc";
}

export const DEFAULT_FLIGHT_SORT: FlightSort = { by: "id", direction: "desc" };

export interface FlightSamplesPage {
  samples: FlightSample[];
  nextAfterSeq: number | null;
}

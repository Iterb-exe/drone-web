import type { FlightEndReason, TelemetryPacket, TelemetrySource } from "../../shared/types";
import { FlightStore, type StoredSample } from "./flight-store";

export const DEFAULT_TELEMETRY_TIMEOUT_MS = 5000;

const FLUSH_INTERVAL_MS = 250;
const MAX_PENDING_SAMPLES = 10;
const REORDER_WINDOW_MS = 250;

interface Arrival {
  packet: TelemetryPacket;
  receivedAtMs: number;
  monotonicMs: number;
}

interface ActiveFlight {
  id: string;
  firstTimestampMs: number;
  nextSeq: number;
  pending: StoredSample[];
  lastFlushAtMs: number;
}

export class FlightRecorder {
  private active?: ActiveFlight;
  private last?: Arrival;
  private resetCandidate?: Arrival;

  constructor(
    private readonly store: FlightStore,
    private readonly source: TelemetrySource,
    private readonly timeoutMs: number,
  ) {}

  ingest(
    packet: TelemetryPacket,
    receivedAtMs = Date.now(),
    monotonicMs = performance.now(),
  ): TelemetryPacket[] {
    this.expire(monotonicMs);
    const arrival = { packet, receivedAtMs, monotonicMs };
    const previousTimestamp = this.last?.packet.timestampMs;
    if (previousTimestamp !== undefined && packet.timestampMs <= previousTimestamp) {
      if (previousTimestamp - packet.timestampMs <= REORDER_WINDOW_MS) return [];

      // Require progress on the lower clock so one late frame cannot split a flight.
      const candidate = this.resetCandidate;
      if (!candidate || packet.timestampMs <= candidate.packet.timestampMs) {
        this.resetCandidate = arrival;
        return [];
      }

      this.finish("clock_reset");
      this.last = undefined;
      this.resetCandidate = undefined;
      this.accept(candidate);
      this.accept(arrival);
      return [candidate.packet, packet];
    }

    this.resetCandidate = undefined;
    this.accept(arrival);
    return [packet];
  }

  private accept({ packet, receivedAtMs, monotonicMs }: Arrival): void {
    if (this.active) {
      const flight = this.active;
      flight.pending.push({
        ...packet,
        receivedAtMs,
        seq: flight.nextSeq++,
        elapsedMs: packet.timestampMs - flight.firstTimestampMs,
      });

      if (!packet.isArmed) this.finish("disarmed");
      else if (flight.pending.length >= MAX_PENDING_SAMPLES) this.flush(monotonicMs);
    } else if (packet.isArmed) {
      const id = this.store.start(this.source, !this.last, {
        ...packet,
        receivedAtMs,
        seq: 0,
        elapsedMs: 0,
      });
      this.active = {
        id,
        firstTimestampMs: packet.timestampMs,
        nextSeq: 1,
        pending: [],
        lastFlushAtMs: monotonicMs,
      };
    }

    this.last = { packet, receivedAtMs, monotonicMs };
  }

  private expire(now: number): void {
    if (this.last && now - this.last.monotonicMs >= this.timeoutMs) {
      this.finish("telemetry_timeout");
      this.last = undefined;
      this.resetCandidate = undefined;
    }
  }

  private flush(now: number): void {
    const flight = this.active;
    if (!flight || flight.pending.length === 0) return;
    this.store.append(flight.id, flight.pending);
    flight.pending = [];
    flight.lastFlushAtMs = now;
  }

  tick(now = performance.now()): void {
    this.expire(now);
    if (this.active && now - this.active.lastFlushAtMs >= FLUSH_INTERVAL_MS) this.flush(now);
  }

  finish(reason: FlightEndReason): void {
    if (!this.active) return;
    this.store.finish(this.active.id, reason, this.active.pending);
    this.active = undefined;
  }
}

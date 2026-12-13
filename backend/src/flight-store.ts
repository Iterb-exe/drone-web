import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_FLIGHT_SORT } from "../../shared/types";
import type {
  FlightDetails,
  FlightEndReason,
  FlightPage,
  FlightSample,
  FlightSamplesPage,
  FlightSort,
  FlightStats,
  FlightSummary,
  TelemetrySource,
} from "../../shared/types";

export interface StoredSample extends FlightSample {
  receivedAtMs: number;
}

type SummaryRow = Omit<FlightSummary, "hadFailsafe" | "partialStart"> & {
  hadFailsafe: number;
  partialStart: number;
};

const summaryColumns = `
  CAST(id AS TEXT) AS id, source, started_at_ms AS startedAtMs,
  ended_at_ms AS endedAtMs, duration_ms AS durationMs, partial_start AS partialStart,
  end_reason AS endReason, had_failsafe AS hadFailsafe, sample_count AS sampleCount
`;

const sortColumns: Record<FlightSort["by"], string> = {
  id: "id",
  date: "started_at_ms",
  duration: "duration_ms",
};

function toSummary(row: SummaryRow): FlightSummary {
  return { ...row, hadFailsafe: row.hadFailsafe === 1, partialStart: row.partialStart === 1 };
}

export class FlightStore {
  private readonly db: DatabaseSync;
  private readonly insertSample;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { timeout: 1000 });
    try {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON");
      this.migrate();
      this.insertSample = this.db.prepare(`
        INSERT INTO telemetry_samples (
          flight_id, seq, timestamp_ms, elapsed_ms, received_at_ms, roll, pitch, yaw,
          altitude, battery_voltage, is_armed, failsafe, east_m, north_m
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private migrate(): void {
    this.transaction(() => {
      const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
      if (version === 2) return;
      if (version !== 0 && version !== 1) {
        throw new Error(`Unsupported flight database version: ${version}`);
      }

      if (version === 0) this.db.exec(`
        CREATE TABLE flight_sessions (
          id INTEGER PRIMARY KEY,
          source TEXT NOT NULL CHECK (source IN ('serial', 'mock')),
          started_at_ms INTEGER NOT NULL,
          partial_start INTEGER NOT NULL CHECK (partial_start IN (0, 1)),
          ended_at_ms INTEGER,
          duration_ms INTEGER,
          end_reason TEXT,
          had_failsafe INTEGER NOT NULL DEFAULT 0 CHECK (had_failsafe IN (0, 1)),
          sample_count INTEGER NOT NULL DEFAULT 0,
          stats_json TEXT
        ) STRICT;
        CREATE INDEX completed_flights_by_source ON flight_sessions (source, id)
          WHERE end_reason IS NOT NULL;
        CREATE TABLE telemetry_samples (
          flight_id INTEGER NOT NULL REFERENCES flight_sessions(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          timestamp_ms INTEGER NOT NULL,
          elapsed_ms INTEGER NOT NULL,
          received_at_ms INTEGER NOT NULL,
          roll REAL NOT NULL,
          pitch REAL NOT NULL,
          yaw REAL NOT NULL,
          altitude REAL NOT NULL,
          battery_voltage REAL NOT NULL,
          is_armed INTEGER NOT NULL CHECK (is_armed IN (0, 1)),
          failsafe INTEGER NOT NULL CHECK (failsafe IN (0, 1)),
          PRIMARY KEY (flight_id, seq)
        ) STRICT, WITHOUT ROWID;
      `);
      this.db.exec(`
        ALTER TABLE telemetry_samples ADD COLUMN east_m REAL;
        ALTER TABLE telemetry_samples ADD COLUMN north_m REAL
          CHECK ((east_m IS NULL) = (north_m IS NULL));
        PRAGMA user_version = 2;
      `);
    });
  }

  private transaction<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private writeSamples(id: string, samples: readonly StoredSample[]): void {
    for (const sample of samples) {
      this.insertSample.run(
        id, sample.seq, sample.timestampMs, sample.elapsedMs, sample.receivedAtMs,
        sample.roll, sample.pitch, sample.yaw, sample.altitude, sample.batteryVoltage,
        Number(sample.isArmed), Number(sample.failsafe),
        sample.position?.eastM ?? null, sample.position?.northM ?? null,
      );
    }
  }

  start(source: TelemetrySource, partialStart: boolean, sample: StoredSample): string {
    return this.transaction(() => {
      const { lastInsertRowid } = this.db.prepare(`
        INSERT INTO flight_sessions (source, started_at_ms, partial_start) VALUES (?, ?, ?)
      `).run(source, sample.receivedAtMs, Number(partialStart));
      const id = String(lastInsertRowid);
      this.writeSamples(id, [sample]);
      return id;
    });
  }

  append(id: string, samples: readonly StoredSample[]): void {
    if (samples.length > 0) this.transaction(() => this.writeSamples(id, samples));
  }

  finish(id: string, reason: FlightEndReason, pending: readonly StoredSample[] = []): void {
    this.transaction(() => {
      this.writeSamples(id, pending);
      const aggregate = this.db.prepare(`
        SELECT COUNT(*) AS sampleCount, MAX(failsafe) AS hadFailsafe,
          AVG(altitude) AS avgAltitude, MAX(altitude) AS maxAltitude,
          MIN(battery_voltage) AS minVoltage, AVG(battery_voltage) AS avgVoltage,
          MAX(ABS(roll)) AS maxRoll, MAX(ABS(pitch)) AS maxPitch,
          AVG(ABS(roll)) AS avgRoll, AVG(ABS(pitch)) AS avgPitch
        FROM telemetry_samples WHERE flight_id = ?
      `).get(id) as Omit<FlightStats, "startVoltage" | "endVoltage"> & {
        sampleCount: number;
        hadFailsafe: number;
      };
      const { sampleCount, hadFailsafe, ...stats } = aggregate;
      const first = this.db.prepare(`
        SELECT battery_voltage AS voltage FROM telemetry_samples
        WHERE flight_id = ? AND seq = 0
      `).get(id) as { voltage: number };
      const last = this.db.prepare(`
        SELECT received_at_ms AS receivedAtMs, elapsed_ms AS elapsedMs, battery_voltage AS voltage
        FROM telemetry_samples WHERE flight_id = ? ORDER BY seq DESC LIMIT 1
      `).get(id) as { receivedAtMs: number; elapsedMs: number; voltage: number };

      this.db.prepare(`
        UPDATE flight_sessions
        SET end_reason = ?, ended_at_ms = MAX(started_at_ms, ?), duration_ms = ?,
          had_failsafe = ?, sample_count = ?, stats_json = ?
        WHERE id = ? AND end_reason IS NULL
      `).run(
        reason, last.receivedAtMs, last.elapsedMs, hadFailsafe, sampleCount,
        JSON.stringify({ ...stats, startVoltage: first.voltage, endVoltage: last.voltage }),
        id,
      );
    });
  }

  recoverOpenFlights(source: TelemetrySource): void {
    const rows = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id FROM flight_sessions WHERE source = ? AND end_reason IS NULL
    `).all(source) as { id: string }[];
    for (const { id } of rows) this.finish(id, "backend_restart");
  }

  list(
    source: TelemetrySource,
    beforeId: number | null,
    limit: number,
    sort: FlightSort = DEFAULT_FLIGHT_SORT,
  ): FlightPage {
    const column = sortColumns[sort.by];
    const direction = sort.direction === "asc" ? "ASC" : "DESC";
    const comparison = sort.direction === "asc" ? ">" : "<";
    // Qualify the column so SQLite sorts the numeric ID, not the text alias in the API result.
    const order = sort.by === "id"
      ? `flight.id ${direction}`
      : `flight.${column} ${direction}, flight.id ${direction}`;
    const params: (string | number)[] = [source];
    let cursor = "";
    if (beforeId !== null) {
      if (sort.by === "id") {
        cursor = `AND flight.id ${comparison} ?`;
        params.push(beforeId);
      } else {
        cursor = `AND (flight.${column}, flight.id) ${comparison} (
          SELECT anchor.${column}, anchor.id FROM flight_sessions AS anchor
          WHERE anchor.id = ? AND anchor.source = ? AND anchor.end_reason IS NOT NULL
        )`;
        params.push(beforeId, source);
      }
    }

    const rows = this.db.prepare(`
      SELECT ${summaryColumns} FROM flight_sessions AS flight
      WHERE flight.source = ? AND flight.end_reason IS NOT NULL ${cursor}
      ORDER BY ${order} LIMIT ?
    `).all(...params, limit + 1) as unknown as SummaryRow[];
    const flights = rows.slice(0, limit).map(toSummary);
    return { flights, nextBeforeId: rows.length > limit ? flights.at(-1)!.id : null };
  }

  get(source: TelemetrySource, id: number): FlightDetails | undefined {
    const row = this.db.prepare(`
      SELECT ${summaryColumns}, stats_json AS statsJson FROM flight_sessions
      WHERE source = ? AND id = ? AND end_reason IS NOT NULL
    `).get(source, id) as (SummaryRow & { statsJson: string }) | undefined;
    if (!row) return undefined;
    const { statsJson, ...summary } = row;
    return { ...toSummary(summary), stats: JSON.parse(statsJson) as FlightStats };
  }

  samples(source: TelemetrySource, id: number, afterSeq: number, limit: number): FlightSamplesPage | undefined {
    const exists = this.db.prepare(`
      SELECT 1 FROM flight_sessions WHERE source = ? AND id = ? AND end_reason IS NOT NULL
    `).get(source, id);
    if (!exists) return undefined;

    type SampleRow = Omit<FlightSample, "isArmed" | "failsafe" | "position"> & {
      isArmed: number;
      failsafe: number;
      eastM: number | null;
      northM: number | null;
    };
    const rows = this.db.prepare(`
      SELECT seq, timestamp_ms AS timestampMs, elapsed_ms AS elapsedMs, roll, pitch, yaw,
        altitude, battery_voltage AS batteryVoltage, is_armed AS isArmed, failsafe,
        east_m AS eastM, north_m AS northM
      FROM telemetry_samples WHERE flight_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(id, afterSeq, limit + 1) as unknown as SampleRow[];
    const samples = rows.slice(0, limit).map(({ eastM, northM, ...row }) => ({
      ...row, isArmed: row.isArmed === 1, failsafe: row.failsafe === 1,
      ...(eastM === null || northM === null ? {} : { position: { eastM, northM } }),
    }));
    return { samples, nextAfterSeq: rows.length > limit ? samples.at(-1)!.seq : null };
  }

  close(): void {
    this.db.close();
  }
}

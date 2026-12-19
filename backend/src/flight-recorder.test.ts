import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { TelemetryPacket } from "../../shared/types";
import { FlightRecorder } from "./flight-recorder";
import { FlightStore } from "./flight-store";

const epoch = 1_800_000_000_000;

function frame(timestampMs: number, overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    timestampMs, roll: 5, pitch: -2, yaw: 90, altitude: 1, batteryVoltage: 16,
    isArmed: true, failsafe: false, ...overrides,
  };
}

// Baza SQLite w pamięci, żeby testy nie zapisywały pliku flights.sqlite.
function setup(t: TestContext): { store: FlightStore; recorder: FlightRecorder } {
  const store = new FlightStore(":memory:");
  t.after(() => store.close());
  return { store, recorder: new FlightRecorder(store, "serial", 5000) };
}

// Podaje ramkę tak, jakby przyszła z portu: czas odbioru = epoch + czas kontrolera.
function send(recorder: FlightRecorder, packet: TelemetryPacket): void {
  recorder.ingest(packet, epoch + packet.timestampMs, packet.timestampMs);
}

test("FlightRecorder: pakiety przed uzbrojeniem nie tworzą lotu", (t) => {
  const { store, recorder } = setup(t);
  for (const ts of [100, 150, 200, 250]) send(recorder, frame(ts, { isArmed: false }));
  recorder.tick(300);
  assert.equal(store.list("serial", null, 25).flights.length, 0);
});

test("FlightRecorder: pełny cykl false -> true -> true -> false zapisuje jeden lot", (t) => {
  const { store, recorder } = setup(t);
  send(recorder, frame(1000, { isArmed: false }));
  send(recorder, frame(1050));
  send(recorder, frame(1100));
  send(recorder, frame(1150, { isArmed: false }));

  const { flights } = store.list("serial", null, 25);
  assert.equal(flights.length, 1);
  const flight = flights[0];
  assert.equal(flight.endReason, "disarmed");
  assert.equal(flight.partialStart, false);
  // Lot obejmuje 2 próbki w stanie uzbrojonym oraz ramkę rozbrojenia, która go zamyka.
  assert.equal(flight.sampleCount, 3);
  const samples = store.samples("serial", Number(flight.id), -1, 25)!.samples;
  assert.equal(samples.filter((sample) => sample.isArmed).length, 2);
  assert.equal(flight.durationMs, 100); // 1150 - 1050 ms według zegara kontrolera
  assert.equal(flight.startedAtMs, epoch + 1050);
  assert.equal(flight.endedAtMs, epoch + 1150);
});

test("FlightRecorder: historia lotu zwraca zapisane wartości próbek", (t) => {
  const { store, recorder } = setup(t);
  send(recorder, frame(2000, { roll: -12.5, pitch: 3.25, altitude: 4.75, batteryVoltage: 16.4 }));
  send(recorder, frame(2050, { roll: 7, pitch: -8.5, altitude: 6, batteryVoltage: 15.9 }));
  send(recorder, frame(2100, { isArmed: false, roll: 0, pitch: 0, altitude: 0.5, batteryVoltage: 15.7 }));

  const [summary] = store.list("serial", null, 25).flights;
  assert.ok(summary);
  const details = store.get("serial", Number(summary.id));
  assert.equal(details?.sampleCount, 3);
  assert.equal(details?.stats.maxAltitude, 6);
  assert.equal(details?.stats.startVoltage, 16.4);
  assert.equal(details?.stats.endVoltage, 15.7);

  const samples = store.samples("serial", Number(summary.id), -1, 25)!.samples;
  assert.deepEqual(
    samples.map(({ seq, elapsedMs, roll, pitch, altitude, batteryVoltage }) =>
      ({ seq, elapsedMs, roll, pitch, altitude, batteryVoltage })),
    [
      { seq: 0, elapsedMs: 0, roll: -12.5, pitch: 3.25, altitude: 4.75, batteryVoltage: 16.4 },
      { seq: 1, elapsedMs: 50, roll: 7, pitch: -8.5, altitude: 6, batteryVoltage: 15.9 },
      { seq: 2, elapsedMs: 100, roll: 0, pitch: 0, altitude: 0.5, batteryVoltage: 15.7 },
    ],
  );
});

test("FlightRecorder: dwa cykle uzbrojenia tworzą dwa niezależne loty", (t) => {
  const { store, recorder } = setup(t);
  send(recorder, frame(1000));
  send(recorder, frame(1100));
  send(recorder, frame(1200, { isArmed: false }));
  send(recorder, frame(1300, { isArmed: false }));
  send(recorder, frame(1400, { altitude: 8 }));
  send(recorder, frame(1500, { isArmed: false }));

  const { flights } = store.list("serial", null, 25);
  assert.deepEqual(flights.map((flight) => flight.id), ["2", "1"]);
  assert.deepEqual(flights.map((flight) => flight.sampleCount), [2, 3]);
  assert.deepEqual(flights.map((flight) => flight.durationMs), [100, 200]);
  assert.equal(store.get("serial", 2)?.stats.maxAltitude, 8);
  assert.equal(store.get("serial", 1)?.stats.maxAltitude, 1);
});

import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseTelemetryLine } from "../../shared/telemetry";
import type { FlightSort, TelemetryPacket } from "../../shared/types";
import { DEFAULT_TELEMETRY_TIMEOUT_MS, FlightRecorder } from "./flight-recorder";
import { FlightStore } from "./flight-store";
import { historyApi } from "./history-api";
import { mockPacket } from "./mock-source";

const epoch = 1_800_000_000_000;

function frame(timestampMs: number, overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    timestampMs, roll: -12, pitch: 4, yaw: 90, altitude: 2, batteryVoltage: 16,
    isArmed: true, failsafe: false, ...overrides,
  };
}

test("validates runtime telemetry, including boolean flags and the controller clock", () => {
  const packet = frame(12345);
  const json = JSON.stringify(packet);
  assert.deepEqual(parseTelemetryLine(` ${json}\r\n`), packet);
  const positioned = frame(12345, { position: { eastM: -3, northM: 0 } });
  assert.deepEqual(parseTelemetryLine(JSON.stringify(positioned)), positioned);
  for (const invalid of [
    "# GROUND", "", "null", json.slice(0, -2),
    json.replace('"isArmed":true', '"isArmed":"false"'),
    json.replace(',"failsafe":false', ""),
    json.replace('"failsafe":false', '"failsafe":0'),
    json.replace("12345", "123.45"),
    json.replace("12345", "-1"),
    json.replace("12345", "9007199254740992"),
    json.replace('"roll":-12', '"roll":1e309'),
    JSON.stringify({ ...packet, position: { eastM: 2 } }),
    JSON.stringify({ ...packet, position: { eastM: "2", northM: 0 } }),
  ]) {
    assert.equal(parseTelemetryLine(invalid), null, invalid);
  }
});

test("records arming through disarming and exposes summaries and paginated samples", async (t) => {
  const store = new FlightStore(":memory:");
  const recorder = new FlightRecorder(store, "serial", 2000);
  const server = createServer(historyApi(store, "serial"));
  t.after(() => {
    server.close();
    store.close();
  });
  function ingest(packet: TelemetryPacket, monotonicMs: number): TelemetryPacket[] {
    const parsed = parseTelemetryLine(JSON.stringify(packet));
    assert.ok(parsed);
    return recorder.ingest(parsed, epoch + monotonicMs, monotonicMs);
  }
  ingest(frame(10000, { isArmed: false }), 0);
  ingest(frame(10050), 50);
  assert.equal(store.list("serial", null, 25).flights.length, 0);
  ingest(frame(10150, { altitude: 9, batteryVoltage: 14, position: { eastM: 2, northM: -4 } }), 120);
  assert.deepEqual(ingest(frame(10150), 125), []);
  assert.deepEqual(ingest(frame(10100), 126), []);
  ingest(frame(10225, { isArmed: false, failsafe: true, batteryVoltage: 15 }), 160);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flights`;
  const list = await (await fetch(base)).json();
  assert.deepEqual(list.flights.map(({ id }: { id: string }) => id), ["1"]);
  const details = await (await fetch(`${base}/1`)).json();
  assert.equal(details.partialStart, false);
  assert.equal(details.endReason, "disarmed");
  assert.equal(details.hadFailsafe, true);
  assert.equal(details.sampleCount, 3);
  assert.equal(details.startedAtMs, epoch + 50);
  assert.equal(details.endedAtMs, epoch + 160);
  assert.equal(details.durationMs, 175);
  assert.equal(details.stats.maxRoll, 12);
  assert.equal(details.stats.maxAltitude, 9);
  assert.equal(details.stats.minVoltage, 14);
  assert.equal(details.stats.endVoltage, 15);

  const first = await (await fetch(`${base}/1/samples?limit=2`)).json();
  assert.deepEqual(first.samples.map(({ elapsedMs }: { elapsedMs: number }) => elapsedMs), [0, 100]);
  assert.equal(first.samples[0].timestampMs, 10050);
  assert.equal(first.samples[0].position, undefined);
  assert.deepEqual(first.samples[1].position, { eastM: 2, northM: -4 });
  const second = await (await fetch(`${base}/1/samples?afterSeq=${first.nextAfterSeq}`)).json();
  assert.equal(second.nextAfterSeq, null);
  assert.equal(second.samples[0].isArmed, false);
  assert.equal(second.samples[0].failsafe, true);

  assert.equal((await fetch(`${base}/1/samples?limit=5001`)).status, 400);
  assert.equal((await fetch(`${base}?sortBy=yaw`)).status, 400);
  assert.equal((await fetch(`${base}?direction=sideways`)).status, 400);
  assert.equal((await fetch(`${base}/99`)).status, 404);
  assert.equal((await fetch(`${base}/99/samples`)).status, 404);
  assert.equal((await fetch(base, { method: "POST" })).status, 405);
  assert.equal(store.list("mock", null, 25).flights.length, 0);
});

test("sorts numeric flight IDs, start times and durations across page boundaries", (t) => {
  const store = new FlightStore(":memory:");
  t.after(() => store.close());
  const flights = Array.from({ length: 12 }, (_, index) => {
    const date = epoch + (index % 4) * 1000;
    const duration = 100 + (index % 3) * 100;
    const recorder = new FlightRecorder(store, "mock", 2000);
    recorder.ingest(frame(1000), date, 0);
    recorder.ingest(frame(1000 + duration, { isArmed: false }), date + duration, duration);
    return { id: index + 1, date, duration };
  });

  const newest = store.list("mock", null, 4);
  assert.deepEqual(newest.flights.map((flight) => flight.id), ["12", "11", "10", "9"]);
  const columns: FlightSort["by"][] = ["id", "date", "duration"];
  for (const by of columns) {
    for (const direction of ["asc", "desc"] as const) {
      const multiplier = direction === "asc" ? 1 : -1;
      const expected = [...flights]
        .sort((a, b) => multiplier * (a[by] - b[by] || a.id - b.id))
        .map((flight) => String(flight.id));
      const actual: string[] = [];
      let beforeId: number | null = null;
      for (let pageIndex = 0; pageIndex < flights.length; pageIndex += 2) {
        const page = store.list("mock", beforeId, 2, { by, direction });
        actual.push(...page.flights.map((flight) => flight.id));
        if (page.nextBeforeId === null) break;
        beforeId = Number(page.nextBeforeId);
      }
      assert.deepEqual(actual, expected, `${by} ${direction}`);
    }
  }
});

test("demo routes vary horizontally and the slalom lands away from its starting point", () => {
  for (const route of ["orbit", "figure-eight", "slalom"] as const) {
    const start = mockPacket(route, 1500);
    const moving = mockPacket(route, 8000);
    const end = mockPacket(route, 25_000);
    assert.deepEqual(start.position, { eastM: 0, northM: 0 });
    assert.ok(Math.hypot(moving.position!.eastM, moving.position!.northM) > 2);
    assert.ok(moving.altitude > 0);
    assert.equal(end.isArmed, false);
    assert.equal(end.altitude, 0);
    assert.ok(Math.abs(end.position!.eastM) < 1e-10);
    assert.ok(Math.abs(end.position!.northM - (route === "slalom" ? 18 : 0)) < 1e-10);
  }
});

test("keeps a flight across a three-second gap and ends at the last sample after five seconds of silence", (t) => {
  const store = new FlightStore(":memory:");
  t.after(() => store.close());
  const recorder = new FlightRecorder(store, "mock", DEFAULT_TELEMETRY_TIMEOUT_MS);
  recorder.ingest(frame(800), epoch, 0);
  recorder.ingest(frame(850), epoch + 330, 50);
  recorder.tick(3050);
  assert.equal(store.get("mock", 1), undefined);
  recorder.ingest(frame(3850), epoch + 3330, 3050);
  recorder.tick(8049);
  assert.equal(store.get("mock", 1), undefined);
  recorder.tick(8050);
  const interrupted = store.get("mock", 1);
  assert.equal(interrupted?.endedAtMs, epoch + 3330);
  assert.equal(interrupted?.durationMs, 3050);
  assert.equal(interrupted?.endReason, "telemetry_timeout");
  assert.equal(interrupted?.hadFailsafe, false);
  assert.equal(interrupted?.sampleCount, 3);

  recorder.ingest(frame(9000), epoch + 8500, 8200);
  recorder.ingest(frame(9100, { isArmed: false }), epoch + 8600, 8300);
  const first = store.list("mock", null, 1);
  assert.equal(first.flights[0].partialStart, true);
  assert.equal(first.nextBeforeId, "2");
  assert.equal(store.list("mock", Number(first.nextBeforeId), 1).flights[0].id, "1");
});

test("requires a second lower timestamp before starting a new controller stream", (t) => {
  const store = new FlightStore(":memory:");
  t.after(() => store.close());
  const recorder = new FlightRecorder(store, "serial", 2000);
  recorder.ingest(frame(8000), epoch, 0);
  assert.deepEqual(recorder.ingest(frame(7000), epoch + 30, 30), []);
  recorder.ingest(frame(8050), epoch + 50, 50);
  assert.equal(store.get("serial", 1), undefined);
  assert.deepEqual(recorder.ingest(frame(50), epoch + 100, 100), []);
  assert.equal(recorder.ingest(frame(100), epoch + 150, 150).length, 2);
  assert.equal(store.get("serial", 1)?.endReason, "clock_reset");
  recorder.finish("backend_shutdown");
  assert.equal(store.get("serial", 2)?.sampleCount, 2);
  assert.equal(store.samples("serial", 2, -1, 25)?.samples[0].elapsedMs, 0);
});

test("recovers an interrupted recording from the last committed sample on disk", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcs-flights-test-"));
  const path = join(directory, "flights.sqlite");
  try {
    const first = new FlightStore(path);
    try {
      const recorder = new FlightRecorder(first, "serial", 2000);
      recorder.ingest(frame(600), epoch, 0);
      recorder.ingest(frame(650, { failsafe: true }), epoch + 50, 50);
      recorder.tick(250);
      recorder.ingest(frame(900), epoch + 300, 300);
    } finally {
      first.close();
    }

    const reopened = new FlightStore(path);
    try {
      reopened.recoverOpenFlights("mock");
      assert.equal(reopened.get("serial", 1), undefined);
      reopened.recoverOpenFlights("serial");
      reopened.recoverOpenFlights("serial");
      const flight = reopened.get("serial", 1);
      assert.equal(flight?.endReason, "backend_restart");
      assert.equal(flight?.sampleCount, 2);
      assert.equal(flight?.hadFailsafe, true);
      assert.equal(flight?.durationMs, 50);
      assert.equal(flight?.endedAtMs, epoch + 50);
    } finally {
      reopened.close();
    }
  } finally {
    unlinkSync(path);
    rmdirSync(directory);
  }
});

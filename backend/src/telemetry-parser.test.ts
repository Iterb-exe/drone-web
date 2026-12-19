import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTelemetryLine } from "../../shared/telemetry";
import type { TelemetryPacket } from "../../shared/types";
import { parseT1CsvLine, type T1ParserState } from "./serial-source";

const validPacket: TelemetryPacket = {
  timestampMs: 12345,
  roll: 1.2,
  pitch: -3.4,
  yaw: 180,
  altitude: 2.5,
  batteryVoltage: 15.8,
  isArmed: true,
  failsafe: false,
};

function withFields(fields: Record<string, unknown>): string {
  return JSON.stringify({ ...validPacket, ...fields });
}

function withoutField(field: keyof TelemetryPacket): string {
  const copy: Record<string, unknown> = { ...validPacket };
  delete copy[field];
  return JSON.stringify(copy);
}

test("parser NDJSON: poprawny pakiet z 8 polami zwraca TelemetryPacket", () => {
  const line = JSON.stringify(validPacket);
  assert.deepEqual(parseTelemetryLine(line), validPacket);
  // Linia z portu szeregowego może mieć znak \r i spacje na końcu.
  assert.deepEqual(parseTelemetryLine(`  ${line}\r\n`), validPacket);
});

test("parser T1 CSV: starsza ramka mapuje się na TelemetryPacket", () => {
  const state: T1ParserState = { integratedYawDeg: 0 };
  const packet = parseT1CsvLine("T1,13550,1,120,-45,16300,0,0,0,0,1", state);
  assert.deepEqual(packet, {
    timestampMs: 13550,
    roll: -0.16,   // atan2(ay, az) dla ay = -45, az = 16300
    pitch: -0.42,  // atan2(-ax, hypot(ay, az)) dla ax = 120
    yaw: 0,        // pierwsza ramka: brak poprzedniej, więc brak całkowania żyroskopu
    altitude: 0,
    batteryVoltage: 0,
    isArmed: true, // pole ready = 1
    failsafe: false,
  });
  assert.equal(state.lastUptimeMs, 13550);

  // Linia NDJSON nie jest ramką T1, więc trafia do parsera JSON (fallback w serial-source).
  const json = JSON.stringify(validPacket);
  assert.equal(parseT1CsvLine(json, { integratedYawDeg: 0 }), null);
  assert.deepEqual(parseTelemetryLine(json), validPacket);
});

test("parser: puste linie, białe znaki i komentarze diagnostyczne zwracają null", () => {
  for (const line of ["", "   ", "# debug info"]) {
    assert.doesNotThrow(() => parseTelemetryLine(line));
    assert.equal(parseTelemetryLine(line), null, JSON.stringify(line));
  }
});

test("parser: urwana ramka z radia jest odrzucana bez wyjątku", () => {
  const truncated = ['{"timestampMs":12345,"roll":1.2', JSON.stringify(validPacket).slice(0, -1), "{"];
  for (const line of truncated) {
    assert.doesNotThrow(() => parseTelemetryLine(line));
    assert.equal(parseTelemetryLine(line), null, line);
  }
});

test("parser: błędne typy pól (liczba lub tekst zamiast boolean) są odrzucane", () => {
  for (const line of [
    withFields({ isArmed: 1 }),
    withFields({ failsafe: "false" }),
    withFields({ roll: "1.2" }),
  ]) {
    assert.equal(parseTelemetryLine(line), null, line);
  }
});

test("parser: brak obowiązkowego pola lub wartość null są odrzucane", () => {
  for (const line of [withoutField("batteryVoltage"), withFields({ roll: null })]) {
    assert.equal(parseTelemetryLine(line), null, line);
  }
});

test("parser: ujemny timestampMs jest odrzucany", () => {
  assert.equal(parseTelemetryLine(withFields({ timestampMs: -10 })), null);
  assert.equal(parseT1CsvLine("T1,-10,1,120,-45,16300,0,0,0,0,1", { integratedYawDeg: 0 }), null);
});

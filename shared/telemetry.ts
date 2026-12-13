import type { HorizontalPosition, TelemetryPacket } from "./types";

function isHorizontalPosition(value: unknown): value is HorizontalPosition {
  if (typeof value !== "object" || value === null) return false;
  const position = value as Record<string, unknown>;
  return Number.isFinite(position.eastM) && Number.isFinite(position.northM);
}

export function isTelemetryPacket(value: unknown): value is TelemetryPacket {
  if (typeof value !== "object" || value === null) return false;

  const packet = value as Record<string, unknown>;
  return (
    typeof packet.timestampMs === "number" &&
    Number.isSafeInteger(packet.timestampMs) &&
    packet.timestampMs >= 0 &&
    Number.isFinite(packet.roll) &&
    Number.isFinite(packet.pitch) &&
    Number.isFinite(packet.yaw) &&
    Number.isFinite(packet.altitude) &&
    Number.isFinite(packet.batteryVoltage) &&
    typeof packet.isArmed === "boolean" &&
    typeof packet.failsafe === "boolean" &&
    (packet.position === undefined || isHorizontalPosition(packet.position))
  );
}

export function parseTelemetryLine(rawLine: string): TelemetryPacket | null {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;

  try {
    const packet: unknown = JSON.parse(line);
    return isTelemetryPacket(packet) ? packet : null;
  } catch {
    return null;
  }
}

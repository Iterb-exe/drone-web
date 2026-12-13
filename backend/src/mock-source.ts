import type { HorizontalPosition, TelemetryPacket } from "../../shared/types";

type DemoRoute = "orbit" | "figure-eight" | "slalom";

const ARM_AT_MS = 1500;
const routes: Record<DemoRoute, {
  durationMs: number;
  altitude: number;
  failsafeAtMs?: number;
  position: (turn: number) => HorizontalPosition;
}> = {
  orbit: {
    durationMs: 16_000,
    altitude: 5,
    position: (turn) => ({ eastM: 6 * Math.sin(turn), northM: 6 * (1 - Math.cos(turn)) }),
  },
  "figure-eight": {
    durationMs: 22_000,
    altitude: 7,
    failsafeAtMs: 14_000,
    position: (turn) => ({ eastM: 10 * Math.sin(turn), northM: 5 * Math.sin(2 * turn) }),
  },
  slalom: {
    durationMs: 19_000,
    altitude: 6,
    position: (turn) => ({ eastM: 4 * Math.sin(2 * turn), northM: 9 * turn / Math.PI }),
  },
};

function clampProgress(progress: number): number {
  return Math.max(0, Math.min(1, progress));
}

export function mockPacket(route: DemoRoute, timestampMs: number): TelemetryPacket {
  const { durationMs, altitude: cruiseAltitude, failsafeAtMs, position } = routes[route];
  const elapsedMs = timestampMs - ARM_AT_MS;
  const isArmed = elapsedMs >= 0 && elapsedMs < durationMs;
  const progress = clampProgress(elapsedMs / durationMs);
  const travel = clampProgress((progress - 0.12) / 0.76);
  const turn = travel * 2 * Math.PI;
  const point = position(turn);
  const ahead = position(turn + 0.01);
  const yaw = (360 + Math.atan2(ahead.eastM - point.eastM, ahead.northM - point.northM) * 180 / Math.PI) % 360;
  const climb = clampProgress(progress / 0.18);
  const descent = clampProgress((1 - progress) / 0.22);
  const altitude = Math.min(climb, descent) * (cruiseAltitude + 1.2 * Math.sin(turn * 2));
  const moving = travel > 0 && travel < 1;

  return {
    timestampMs,
    roll: moving ? (route === "orbit" ? 11 : 16 * Math.sin(turn * 2)) : 0,
    pitch: moving ? -10 + 3 * Math.cos(turn) : 0,
    yaw,
    altitude,
    position: point,
    batteryVoltage: Math.max(13.8, 16.4 - timestampMs * 0.000005),
    isArmed,
    failsafe: failsafeAtMs !== undefined && elapsedMs >= failsafeAtMs && elapsedMs < failsafeAtMs + 900,
  };
}

export function startMockSource(onPacket: (packet: TelemetryPacket) => void): () => void {
  const start = performance.now();
  let nextFrame = start + 50;
  let timer = setTimeout(emit, 50);

  function emit(): void {
    const now = performance.now();
    onPacket(mockPacket("orbit", Math.floor(now - start)));
    nextFrame = Math.max(nextFrame + 50, now + 1);
    timer = setTimeout(emit, nextFrame - performance.now());
  }

  return () => clearTimeout(timer);
}

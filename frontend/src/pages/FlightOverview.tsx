import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import uPlot from "uplot";
import {
  ArrowLeft,
  Activity,
  Battery,
  Calendar,
  Clock,
  Compass,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import { getRecordedFlight, HistoryError } from "../data/flights";
import { formatFlightDate, formatFlightDuration, formatFlightTime } from "../data/flight-display";
import DroneAttitude3D from "../components/DroneAttitude3D";
import FlightStatus from "../components/FlightStatus";
import type { FlightDetails, FlightSample } from "../../../shared/types";
import type { SeriesConfig } from "../components/RealtimeChart";

const GAP_MS = 250;
const altitudeSeries: SeriesConfig[] = [
  { label: "Wysokość", color: "#38bdf8", unit: "m", extract: (packet) => packet.altitude },
];
const voltageSeries: SeriesConfig[] = [
  { label: "Napięcie", color: "#fbbf24", unit: "V", extract: (packet) => packet.batteryVoltage },
];
const attitudeSeries: SeriesConfig[] = [
  { label: "Roll", color: "#818cf8", unit: "°", extract: (packet) => packet.roll },
  { label: "Pitch", color: "#c084fc", unit: "°", extract: (packet) => packet.pitch },
];

interface RecordedFlightChartProps {
  title: string;
  samples: FlightSample[];
  series: SeriesConfig[];
  elapsedMs: number;
  onSeek: (elapsedMs: number) => void;
}

function RecordedFlightChart({
  title,
  samples,
  series,
  elapsedMs,
  onSeek,
}: RecordedFlightChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);

  useEffect(() => {
    if (!containerRef.current || samples.length === 0) return;

    const timestamps: number[] = [];
    const values = series.map(() => [] as (number | null)[]);
    let previousMs: number | undefined;
    for (const sample of samples) {
      if (previousMs !== undefined && sample.elapsedMs - previousMs > GAP_MS) {
        timestamps.push((previousMs + sample.elapsedMs) / 2000);
        values.forEach((column) => column.push(null));
      }
      timestamps.push(sample.elapsedMs / 1000);
      series.forEach((config, index) => values[index].push(config.extract(sample)));
      previousMs = sample.elapsedMs;
    }
    const data: uPlot.AlignedData = [timestamps, ...values];

    const opts: uPlot.Options = {
      width: containerRef.current.clientWidth,
      height: window.innerWidth < 640 ? 220 : 260,
      cursor: {
        focus: { prox: -1 },
        drag: { x: false, y: false },
      },
      scales: {
        x: { time: false },
      },
      axes: [
        {
          stroke: "#71717a",
          grid: { stroke: "#27272a", width: 1 },
          values: (_u, vals) => vals.map((v) => `${Number(v.toFixed(2))} s`),
        },
        {
          stroke: "#71717a",
          grid: { stroke: "#27272a", width: 1 },
          values: (_u, vals) =>
            vals.map((v) => `${v.toFixed(1)} ${series[0]?.unit ?? ""}`),
        },
      ],
      series: [
        {
          label: "Czas lotu",
          value: (_u, v) => (v != null ? `${v.toFixed(2)} s` : "--"),
        },
        ...series.map((s) => ({
          label: `${s.label} (${s.unit})`,
          stroke: s.color,
          width: 2,
          fill: `${s.color}15`,
          value: (_u: uPlot, value: number | null) =>
            value == null ? "--" : `${value.toFixed(2)} ${s.unit}`,
        })),
      ],
    };

    const u = new uPlot(opts, data, containerRef.current);
    plotRef.current = u;

    const handlePointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || samples.length < 2) return;
      const position = event.clientX - u.over.getBoundingClientRect().left;
      onSeek(u.posToVal(position, "x") * 1000);
    };
    u.over.addEventListener("pointerdown", handlePointerDown);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        u.setSize({
          width: entry.contentRect.width,
          height: window.innerWidth < 640 ? 220 : 260,
        });
      }
    });

    resizeObserver.observe(containerRef.current);

    return () => {
      u.over.removeEventListener("pointerdown", handlePointerDown);
      resizeObserver.disconnect();
      u.destroy();
      plotRef.current = null;
    };
  }, [samples, series, onSeek]);

  // Lekka aktualizacja samego kursora (bez przebudowy DOM i bez skakania scrolla)
  useEffect(() => {
    const u = plotRef.current;
    if (!u || samples.length < 2 || u.bbox.width <= 0) return;

    const leftPx = u.valToPos(elapsedMs / 1000, "x");
    u.setCursor({ left: leftPx, top: 20 }, false);
  }, [elapsedMs, samples]);

  return (
    <div className="p-4 sm:p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm sm:text-base font-semibold text-zinc-200">
          {title}
        </h3>
        <span className="text-[11px] text-zinc-500">
          Kliknij wykres, aby przejść do wybranej sekundy
        </span>
      </div>
      <div
        ref={containerRef}
        className="w-full min-h-[220px] sm:min-h-[260px]"
      />
    </div>
  );
}

export default function FlightOverview() {
  const { flightId } = useParams<{ flightId: string }>();
  return flightId ? <FlightLoader key={flightId} flightId={flightId} /> : null;
}

function FlightLoader({ flightId }: { flightId: string }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    attempt: number;
    recorded?: { flight: FlightDetails; samples: FlightSample[] };
    notFound?: boolean;
  }>();

  useEffect(() => {
    const request = new AbortController();
    getRecordedFlight(flightId, request.signal).then(
      (recorded) => {
        if (!request.signal.aborted) setResult({ attempt, recorded });
      },
      (error: unknown) => {
        if (!request.signal.aborted) {
          setResult({ attempt, notFound: error instanceof HistoryError && error.status === 404 });
        }
      },
    );
    return () => request.abort();
  }, [flightId, attempt]);

  if (!result || result.attempt !== attempt) {
    return <p role="status" className="text-sm text-zinc-400">Wczytywanie zapisanego lotu…</p>;
  }
  if (result.recorded?.samples.length) return <FlightReplay {...result.recorded} />;

  const message = result.notFound
    ? "Nie znaleziono zapisanego lotu."
    : result.recorded
      ? "Brak próbek do odtworzenia."
      : "Nie udało się odczytać zapisanego lotu.";
  return (
    <div className="space-y-3">
      <p role="status">{message}</p>
      <Link to="/" className="mr-4 text-sky-400">Wróć do historii</Link>
      {!result.notFound && !result.recorded && (
        <button type="button" className="text-sky-400" onClick={() => setAttempt((value) => value + 1)}>
          Spróbuj ponownie
        </button>
      )}
    </div>
  );
}

function findSampleIndex(samples: FlightSample[], elapsedMs: number): number {
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (samples[middle].elapsedMs <= elapsedMs) low = middle;
    else high = middle - 1;
  }
  return low;
}

function FlightReplay({ flight, samples }: { flight: FlightDetails; samples: FlightSample[] }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const playhead = useRef(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 5>(1);
  const { durationMs, stats } = flight;

  const seek = useCallback((timeMs: number) => {
    if (!Number.isFinite(timeMs)) return;
    const position = Math.max(0, Math.min(timeMs, durationMs));
    setIsPlaying(false);
    playhead.current = position;
    setElapsedMs(position);
  }, [durationMs]);

  useEffect(() => {
    if (!isPlaying) return;
    const initialMs = playhead.current;
    const started = performance.now();
    let frame: number;

    function advance(now: number): void {
      const position = Math.min(durationMs, initialMs + (now - started) * playbackSpeed);
      playhead.current = position;
      setElapsedMs(position);
      if (position < durationMs) frame = requestAnimationFrame(advance);
      else setIsPlaying(false);
    }

    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [durationMs, isPlaying, playbackSpeed]);

  const selectedIndex = findSampleIndex(samples, elapsedMs);
  const currentSample = samples[selectedIndex];
  const inGap = elapsedMs - currentSample.elapsedMs > GAP_MS;
  const currentSec = (elapsedMs / 1000).toFixed(2);

  return (
    <div className="space-y-6 sm:space-y-8">
      {/* Nagłówek powrotu i metadane lotu */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between pb-6 border-b border-zinc-800">
        <div className="space-y-2">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-zinc-400 hover:text-zinc-100 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Powrót do panelu głównego
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl sm:text-3xl font-bold font-mono text-sky-400">
              {flight.id}
            </h2>
            <FlightStatus flight={flight} />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-3 text-xs sm:text-sm">
          <div className="px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-zinc-400 block text-xs">Data lotu</span>
            <span className="font-semibold text-zinc-100 flex items-center gap-1.5 mt-0.5">
              <Calendar className="w-3.5 h-3.5 text-sky-400" />
              {formatFlightDate(flight.startedAtMs)}
            </span>
          </div>

          <div className="px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-zinc-400 block text-xs">Przedział czasu</span>
            <span className="font-semibold text-zinc-100 tabular-nums block mt-0.5">
              {formatFlightTime(flight.startedAtMs)} – {formatFlightTime(flight.endedAtMs)}
            </span>
          </div>

          <div className="col-span-2 sm:col-span-1 px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-zinc-400 block text-xs">Czas trwania</span>
            <span className="font-semibold text-emerald-400 flex items-center gap-1.5 mt-0.5">
              <Clock className="w-3.5 h-3.5" />
              {formatFlightDuration(durationMs)}
            </span>
          </div>
        </div>
      </div>

      {/* Sekcja 1: Rekonstrukcja 3D lotu + Oś czasu */}
      <section className="space-y-4">
        <h3 className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-zinc-400">
          Odtwarzacz przebiegu lotu 3D i oś czasu (Timeline)
        </h3>

        <DroneAttitude3D overridePacket={currentSample} trackSamples={samples} />

        <div className="p-4 sm:p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={durationMs === 0}
                onClick={() => {
                  if (isPlaying) setIsPlaying(false);
                  else {
                    if (playhead.current >= durationMs) seek(0);
                    setIsPlaying(true);
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-zinc-950 font-semibold text-xs sm:text-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-4 h-4 fill-current" />
                    Pauza
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    Odtwórz lot
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => seek(0)}
                title="Przewiń na początek"
                className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <div className="flex items-center rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 ml-1">
                {([1, 2, 5] as const).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setPlaybackSpeed(spd)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      playbackSpeed === spd
                        ? "bg-zinc-800 text-sky-400"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            <div className="text-xs sm:text-sm font-mono tabular-nums text-zinc-300 bg-zinc-950 px-3 py-1.5 rounded-lg border border-zinc-800">
              Czas misji:{" "}
              <strong className="text-sky-400">{formatFlightDuration(elapsedMs)}</strong>{" "}
              / {formatFlightDuration(durationMs)}{" "}
              <span className="text-zinc-500">({currentSec}s)</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <input
              type="range"
              min={0}
              max={durationMs}
              value={Math.round(elapsedMs)}
              disabled={durationMs === 0}
              aria-label="Czas odtwarzania lotu"
              onChange={(event) => seek(Number(event.target.value))}
              className="w-full h-2 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-sky-400"
            />
            <div className="flex justify-between text-[11px] font-mono text-zinc-500">
              <span>00:00 (Start: {formatFlightTime(flight.startedAtMs)})</span>
              <span>
                {formatFlightDuration(durationMs)} (Koniec: {formatFlightTime(flight.endedAtMs)})
              </span>
            </div>
          </div>

          {inGap && (
            <p className="text-xs text-amber-400">Przerwa w zapisie. Podgląd pokazuje ostatnią dostępną próbkę.</p>
          )}

          <div className="pt-3 border-t border-zinc-800/80 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70">
              <span className="text-zinc-500 block">Wysokość (w {currentSec}s)</span>
              <span className="text-sm sm:text-base font-bold text-sky-400 tabular-nums">
                {currentSample.altitude.toFixed(2)} m
              </span>
            </div>

            <div className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70">
              <span className="text-zinc-500 block">Napięcie 4S</span>
              <span className="text-sm sm:text-base font-bold text-amber-400 tabular-nums">
                {currentSample.batteryVoltage.toFixed(2)} V
              </span>
            </div>

            <div className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70">
              <span className="text-zinc-500 block">Kąt Roll / Pitch</span>
              <span className="text-sm sm:text-base font-bold text-indigo-400 tabular-nums">
                {currentSample.roll.toFixed(1)}° / {currentSample.pitch.toFixed(1)}°
              </span>
            </div>

            <div className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70">
              <span className="text-zinc-500 block">Kurs (Yaw)</span>
              <span className="text-sm sm:text-base font-bold text-zinc-200 tabular-nums">
                {currentSample.yaw.toFixed(0)}°
              </span>
            </div>

            <div className="col-span-2 sm:col-span-1 p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70">
              <span className="text-zinc-500 block">Stan systemu</span>
              <span
                className={`text-sm font-bold ${
                  currentSample.failsafe
                    ? "text-red-400"
                    : currentSample.isArmed
                    ? "text-emerald-400"
                    : "text-zinc-400"
                }`}
              >
                {currentSample.failsafe
                  ? "FAILSAFE!"
                  : currentSample.isArmed
                  ? "ARMED"
                  : "DISARMED"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Sekcja 2: Kafelki ze statystykami podsumowującymi */}
      <section className="space-y-3">
        <h3 className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-zinc-400">
          Podsumowanie parametrów (Statystyki całej sesji)
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="text-xs font-medium">Wysokość (AGL)</span>
              <Activity className="w-4 h-4 text-sky-400" />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <span className="text-xs text-zinc-500 block">Średnia</span>
                <span className="text-lg sm:text-xl font-bold tabular-nums text-zinc-100">
                  {stats.avgAltitude.toFixed(2)} m
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Maksymalna</span>
                <span className="text-lg sm:text-xl font-bold tabular-nums text-sky-400">
                  {stats.maxAltitude.toFixed(2)} m
                </span>
              </div>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="text-xs font-medium">Pakiet LiPo 4S</span>
              <Battery className="w-4 h-4 text-amber-400" />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <span className="text-xs text-zinc-500 block">Start</span>
                <span className="text-sm sm:text-base font-bold tabular-nums text-zinc-100">
                  {stats.startVoltage.toFixed(2)} V
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Średnie</span>
                <span className="text-sm sm:text-base font-bold tabular-nums text-zinc-300">
                  {stats.avgVoltage.toFixed(2)} V
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Minimum</span>
                <span className="text-sm sm:text-base font-bold tabular-nums text-amber-400">
                  {stats.minVoltage.toFixed(2)} V
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Koniec</span>
                <span className="text-sm sm:text-base font-bold tabular-nums text-zinc-100">
                  {stats.endVoltage.toFixed(2)} V
                </span>
              </div>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="text-xs font-medium">Wychylenia (Roll / Pitch)</span>
              <Compass className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <span className="text-xs text-zinc-500 block">Max Roll / Pitch</span>
                <span className="text-base sm:text-lg font-bold tabular-nums text-indigo-400">
                  {stats.maxRoll.toFixed(1)}° / {stats.maxPitch.toFixed(1)}°
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Śr. odchylenie</span>
                <span className="text-base sm:text-lg font-bold tabular-nums text-zinc-100">
                  {stats.avgRoll.toFixed(1)}° / {stats.avgPitch.toFixed(1)}°
                </span>
              </div>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="text-xs font-medium">Rejestracja danych</span>
              <ShieldAlert className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <span className="text-xs text-zinc-500 block">Zapisane próbki</span>
                <span className="text-lg sm:text-xl font-bold tabular-nums text-zinc-100">
                  {flight.sampleCount} pkt
                </span>
              </div>
              <div>
                <span className="text-xs text-zinc-500 block">Failsafe</span>
                <span
                  className={`text-lg sm:text-xl font-bold ${
                    flight.hadFailsafe ? "text-amber-400" : "text-emerald-400"
                  }`}
                >
                  {flight.hadFailsafe ? "TAK" : "BRAK"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Sekcja 3: Wykresy przebiegu czasowego zsynchronizowane z osią czasu */}
      <section className="space-y-4">
        <h3 className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-zinc-400">
          Wykresy przebiegu misji (zsynchronizowane z suwakiem 3D)
        </h3>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <RecordedFlightChart
            title="Profil wysokości barometrycznej (AGL)"
            samples={samples}
            elapsedMs={elapsedMs}
            onSeek={seek}
            series={altitudeSeries}
          />

          <RecordedFlightChart
            title="Krzywa rozładowania pakietu 4S LiPo"
            samples={samples}
            elapsedMs={elapsedMs}
            onSeek={seek}
            series={voltageSeries}
          />
        </div>

        <RecordedFlightChart
          title="Przebieg orientacji kątowej (Roll & Pitch)"
          samples={samples}
          elapsedMs={elapsedMs}
          onSeek={seek}
          series={attitudeSeries}
        />
      </section>
    </div>
  );
}

import type { FlightEndReason, FlightSummary } from "../../../shared/types";

const reasons: Record<FlightEndReason, string> = {
  disarmed: "Rozbrojenie",
  telemetry_timeout: "Utrata telemetrii",
  clock_reset: "Reset zegara kontrolera",
  backend_shutdown: "Zatrzymanie backendu",
  backend_restart: "Przerwanie pracy backendu",
};

export default function FlightStatus({ flight }: { flight: FlightSummary }) {
  const complete = flight.endReason === "disarmed";
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
        complete
          ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-400"
          : "border-zinc-700 bg-zinc-800 text-zinc-300"
      }`}>
        {reasons[flight.endReason]}
      </span>
      {flight.hadFailsafe && (
        <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-400">
          Failsafe
        </span>
      )}
      {flight.partialStart && (
        <span className="rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-300">
          Niepełny początek
        </span>
      )}
      {flight.source === "mock" && (
        <span className="rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-xs font-medium text-sky-400">
          Demo
        </span>
      )}
    </span>
  );
}

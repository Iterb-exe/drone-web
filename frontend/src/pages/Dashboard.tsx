import { Link } from "react-router-dom";
import {
  Activity,
  Battery,
  ChevronRight,
  Compass,
  ShieldAlert,
} from "lucide-react";
import { useTelemetry } from "../context/useTelemetry";
import DroneAttitude3D from "../components/DroneAttitude3D";
import FlightHistory from "../components/FlightHistory";

export default function Dashboard() {
  const { displayTelemetry: t } = useTelemetry();

  const cards = [
    {
      id: "battery",
      title: "Zasilanie (4S)",
      value: t ? `${t.batteryVoltage.toFixed(2)} V` : "--",
      subtitle: "Napięcie ogniw LiPo",
      icon: Battery,
      iconColor: "text-amber-400",
      borderHover: "hover:border-amber-500/50",
    },
    {
      id: "altitude",
      title: "Wysokość (Baro)",
      value: t ? `${t.altitude.toFixed(2)} m` : "--",
      subtitle: "Wysokość względna AGL",
      icon: Activity,
      iconColor: "text-sky-400",
      borderHover: "hover:border-sky-500/50",
    },
    {
      id: "attitude",
      title: "Roll / Pitch",
      value: t ? `${t.roll.toFixed(1)}° / ${t.pitch.toFixed(1)}°` : "--",
      subtitle: "Orientacja kątowa IMU",
      icon: Compass,
      iconColor: "text-indigo-400",
      borderHover: "hover:border-indigo-500/50",
    },
    {
      id: "status",
      title: "Status systemu",
      value: t ? (t.isArmed ? "ARMED" : "DISARMED") : "--",
      subtitle: t ? (t.failsafe ? "TRYB AWARYJNY (FAILSAFE)" : "Systemy w normie") : "Brak świeżej telemetrii",
      icon: ShieldAlert,
      iconColor: "text-emerald-400",
      valueColor: t?.isArmed ? "text-emerald-400" : "text-zinc-400",
      borderHover: "hover:border-emerald-500/50",
    },
  ];

  return (
    <div className="space-y-8 sm:space-y-10">
      {/* Sekcja 1: Telemetria na żywo */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-zinc-400">
            Telemetria na żywo (kliknij kafelek, aby otworzyć wykres)
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
          {cards.map((card) => {
            const IconComponent = card.icon;
            return (
              <Link
                key={card.id}
                to={`/metric/${card.id}`}
                className={`group p-5 sm:p-6 rounded-xl bg-zinc-900 border border-zinc-800 ${card.borderHover} transition-all active:scale-[0.98] flex flex-col justify-between gap-4`}
              >
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="text-sm font-medium">{card.title}</span>
                  <IconComponent className={`w-5 h-5 ${card.iconColor}`} />
                </div>

                <div>
                  <span
                    className={`text-2xl sm:text-3xl font-bold tabular-nums tracking-tight ${
                      card.valueColor ?? "text-zinc-100"
                    }`}
                  >
                    {card.value}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80 text-xs text-zinc-400 group-hover:text-zinc-200 transition-colors">
                  <span>{card.subtitle}</span>
                  <span className="flex items-center gap-0.5 font-medium">
                    Wykres
                    <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Sekcja 2: Wizualizacja 3D orientacji drona na żywo */}
      <section className="space-y-3">
        <DroneAttitude3D compact />
      </section>

      <FlightHistory />
    </div>
  );
}

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Database } from "lucide-react";
import { Link } from "react-router-dom";
import { DEFAULT_FLIGHT_SORT, type FlightPage, type FlightSort } from "../../../shared/types";
import { getFlights } from "../data/flights";
import { formatFlightDate, formatFlightDuration, formatFlightTime } from "../data/flight-display";
import FlightStatus from "./FlightStatus";

const columns: { label: string; sortBy?: FlightSort["by"] }[] = [
  { label: "ID lotu", sortBy: "id" },
  { label: "Data", sortBy: "date" },
  { label: "Start" },
  { label: "Koniec" },
  { label: "Czas trwania", sortBy: "duration" },
  { label: "Status" },
  { label: "Analiza" },
];

interface HistoryQuery {
  sort: FlightSort;
  cursors: string[];
}

export default function FlightHistory() {
  const [query, setQuery] = useState<HistoryQuery>({ sort: DEFAULT_FLIGHT_SORT, cursors: [] });
  const [history, setHistory] = useState<{
    loaded?: { query: HistoryQuery; page: FlightPage };
    failedQuery?: HistoryQuery;
  }>({});
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const cursor = query.cursors.at(-1) ?? null;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function refresh(): Promise<void> {
      try {
        const page = await getFlights(cursor, query.sort, request.signal);
        if (!request.signal.aborted) setHistory({ loaded: { query, page } });
      } catch {
        if (!request.signal.aborted) {
          setHistory((previous) => ({ ...previous, failedQuery: query }));
        }
      } finally {
        if (!request.signal.aborted && cursor === null) timer = setTimeout(refresh, 5000);
      }
    }

    void refresh();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [query, retry]);

  const { loaded, failedQuery } = history;
  const failed = failedQuery === query;
  const visibleQuery = loaded?.query ?? query;
  const { sort, cursors } = visibleQuery;
  const flights = loaded?.page.flights ?? [];
  const next = loaded?.page.nextBeforeId;
  const updating = Boolean(loaded && loaded.query !== query && !failed);

  function changeSort(by: FlightSort["by"]): void {
    setQuery(({ sort: requestedSort }) => ({
      sort: {
        by,
        direction: requestedSort.by === by && requestedSort.direction === "desc" ? "asc" : "desc",
      },
      cursors: [],
    }));
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Database className="h-4 w-4 text-sky-400" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400 sm:text-sm">
          Historia zapisanych lotów
        </h2>
      </div>

      {!loaded && !failed && <p role="status" className="text-sm text-zinc-400">Wczytywanie historii lotów…</p>}
      {failed && (
        <div role="alert" className="flex items-center gap-3 text-sm text-amber-400">
          Nie udało się odczytać historii lotów.
          <button type="button" className="underline" onClick={() => setRetry((value) => value + 1)}>
            Spróbuj ponownie
          </button>
        </div>
      )}
      {loaded && flights.length === 0 && (
        <p className="text-sm text-zinc-400">Brak zapisanych lotów.</p>
      )}

      {flights.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-300 md:hidden">
            <label htmlFor="flight-sort">Sortuj według</label>
            <select
              id="flight-sort"
              value={query.sort.by}
              onChange={(event) => changeSort(event.target.value as FlightSort["by"])}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5"
            >
              {columns.map(({ label, sortBy }) =>
                sortBy && <option key={sortBy} value={sortBy}>{label}</option>,
              )}
            </select>
            <button
              type="button"
              aria-label={`Kierunek sortowania: ${query.sort.direction === "asc" ? "rosnąco" : "malejąco"}. Zmień kierunek`}
              onClick={() => changeSort(query.sort.by)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5"
            >
              {query.sort.direction === "asc" ? "Rosnąco" : "Malejąco"}
            </button>
          </div>
          <div className="grid gap-3 md:hidden" aria-busy={updating}>
            {flights.map((flight) => (
              <Link
                key={flight.id}
                to={`/flight/${flight.id}`}
                className="block space-y-3 rounded-xl border border-zinc-800 bg-zinc-900 p-4 hover:border-zinc-700"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-sm font-bold text-sky-400">{flight.id}</span>
                  <FlightStatus flight={flight} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                  <span>{formatFlightDate(flight.startedAtMs)}</span>
                  <span>{formatFlightDuration(flight.durationMs)}</span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-zinc-800 pt-2 text-xs text-zinc-300">
                  <span>{formatFlightTime(flight.startedAtMs)} – {formatFlightTime(flight.endedAtMs)}</span>
                  <ChevronRight className="h-4 w-4" />
                </div>
              </Link>
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900 md:block">
            <table className="w-full border-collapse text-left">
              <thead className="border-b border-zinc-800 bg-zinc-950/50 text-xs font-semibold uppercase text-zinc-400">
                <tr>
                  {columns.map(({ label, sortBy }) => {
                    const active = sort.by === sortBy;
                    const order = sort.direction === "asc" ? "ascending" : "descending";
                    const SortIcon = active ? (sort.direction === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
                    return (
                      <th key={label} scope="col" aria-sort={active ? order : undefined} className="px-4 py-3.5">
                        {sortBy ? (
                          <button
                            type="button"
                            onClick={() => changeSort(sortBy)}
                            className={`inline-flex items-center gap-1.5 whitespace-nowrap uppercase hover:text-sky-300 ${active ? "text-sky-400" : ""}`}
                          >
                            {label} <SortIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          </button>
                        ) : label}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800 text-sm" aria-busy={updating}>
                {flights.map((flight) => (
                  <tr key={flight.id} className="hover:bg-zinc-800/40">
                    <td className="px-4 py-4 font-mono font-semibold text-sky-400">
                      <Link to={`/flight/${flight.id}`} className="hover:underline">{flight.id}</Link>
                    </td>
                    <td className="px-4 py-4">{formatFlightDate(flight.startedAtMs)}</td>
                    <td className="px-4 py-4 tabular-nums">{formatFlightTime(flight.startedAtMs)}</td>
                    <td className="px-4 py-4 tabular-nums">{formatFlightTime(flight.endedAtMs)}</td>
                    <td className="px-4 py-4 tabular-nums">{formatFlightDuration(flight.durationMs)}</td>
                    <td className="px-4 py-4"><FlightStatus flight={flight} /></td>
                    <td className="px-4 py-4">
                      <Link to={`/flight/${flight.id}`} className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium hover:bg-zinc-700">
                        Pełny raport <ChevronRight className="h-4 w-4" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {(cursors.length > 0 || next) && (
        <div className="flex gap-4 text-sm text-sky-400">
          {cursors.length > 0 && (
            <button type="button" disabled={updating} onClick={() => setQuery({ sort, cursors: cursors.slice(0, -1) })}>
              Poprzednia strona
            </button>
          )}
          {next && (
            <button type="button" disabled={updating} onClick={() => setQuery({ sort, cursors: [...cursors, next] })}>
              Następna strona
            </button>
          )}
        </div>
      )}
    </section>
  );
}

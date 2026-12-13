import type {
  FlightDetails,
  FlightPage,
  FlightSample,
  FlightSamplesPage,
  FlightSort,
} from "../../../shared/types";

export class HistoryError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Flight history request failed (${status})`);
    this.status = status;
  }
}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new HistoryError(response.status);
  return response.json() as Promise<T>;
}

export function getFlights(beforeId: string | null, sort: FlightSort, signal: AbortSignal): Promise<FlightPage> {
  const query = new URLSearchParams({ sortBy: sort.by, direction: sort.direction });
  if (beforeId !== null) query.set("beforeId", beforeId);
  return get<FlightPage>(`/api/flights?${query}`, signal);
}

export async function getRecordedFlight(
  flightId: string,
  signal: AbortSignal,
): Promise<{ flight: FlightDetails; samples: FlightSample[] }> {
  const path = `/api/flights/${encodeURIComponent(flightId)}`;
  const flight = await get<FlightDetails>(path, signal);
  const samples: FlightSample[] = [];
  let afterSeq: number | null = -1;

  do {
    const page: FlightSamplesPage = await get(`${path}/samples?afterSeq=${afterSeq}`, signal);
    samples.push(...page.samples);
    afterSeq = page.nextAfterSeq;
  } while (afterSeq !== null);

  return { flight, samples };
}

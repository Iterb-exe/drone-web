import type { IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_FLIGHT_SORT } from "../../shared/types";
import type { TelemetrySource } from "../../shared/types";
import type { FlightStore } from "./flight-store";

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function integer(value: string | null, min: number, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (value === null || !/^-?\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : undefined;
}

export function historyApi(store: FlightStore, source: TelemetrySource) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      return json(response, 400, { error: "Invalid URL" });
    }
    const match = /^\/api\/flights(?:\/(\d+)(\/samples)?)?$/.exec(url.pathname);
    if (!match) return json(response, 404, { error: "Not found" });
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      return json(response, 405, { error: "Method not allowed" });
    }

    try {
      const [, rawId, samplesPath] = match;
      if (!rawId) {
        const limit = integer(url.searchParams.get("limit") ?? "25", 1, 100);
        const beforeId = url.searchParams.has("beforeId")
          ? integer(url.searchParams.get("beforeId"), 1)
          : null;
        if (limit === undefined || beforeId === undefined) {
          return json(response, 400, { error: "Invalid flight pagination" });
        }
        const by = url.searchParams.get("sortBy") ?? DEFAULT_FLIGHT_SORT.by;
        const direction = url.searchParams.get("direction") ?? DEFAULT_FLIGHT_SORT.direction;
        if ((by !== "id" && by !== "date" && by !== "duration") ||
            (direction !== "asc" && direction !== "desc")) {
          return json(response, 400, { error: "Invalid flight sorting" });
        }
        return json(response, 200, store.list(source, beforeId, limit, { by, direction }));
      }

      const id = integer(rawId, 1);
      if (id === undefined) return json(response, 404, { error: "Flight not found" });
      if (samplesPath) {
        const afterSeq = integer(url.searchParams.get("afterSeq") ?? "-1", -1);
        const limit = integer(url.searchParams.get("limit") ?? "2000", 1, 5000);
        if (afterSeq === undefined || limit === undefined) {
          return json(response, 400, { error: "Invalid sample pagination" });
        }
        const page = store.samples(source, id, afterSeq, limit);
        return page
          ? json(response, 200, page)
          : json(response, 404, { error: "Flight not found" });
      }

      const flight = store.get(source, id);
      return flight
        ? json(response, 200, flight)
        : json(response, 404, { error: "Flight not found" });
    } catch (error) {
      console.error("[History] Failed to read flight history", error);
      json(response, 500, { error: "Flight history unavailable" });
    }
  };
}

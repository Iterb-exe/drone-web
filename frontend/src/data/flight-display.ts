const dateFormat = new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium" });
const timeFormat = new Intl.DateTimeFormat("pl-PL", { timeStyle: "medium" });

export function formatFlightDate(timestampMs: number): string {
  return dateFormat.format(timestampMs);
}

export function formatFlightTime(timestampMs: number): string {
  return timeFormat.format(timestampMs);
}

export function formatFlightDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [...(hours ? [hours] : []), minutes, seconds]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

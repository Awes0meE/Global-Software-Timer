import type { AppRuntimeStatus } from "./api";

export type DurationFormat = "decimal_hours" | "hours_minutes";

const RUNTIME_STATUS_LABELS: Record<AppRuntimeStatus, string> = {
  foreground: "窗口运行",
  tray: "后台运行",
  background: "后台运行",
  closed: "未运行",
};

/** A software's runtime status as the 概览 table and the CSV exports name it. */
export function runtimeStatusLabelZh(status: AppRuntimeStatus): string {
  return RUNTIME_STATUS_LABELS[status] ?? RUNTIME_STATUS_LABELS.closed;
}

export interface DurationPart {
  value: string;
  unit: "小时" | "分钟";
}

/** Duration split into number/unit pairs so displays can size digits and units separately. */
export function formatDurationPartsZh(
  totalSeconds: number,
  durationFormat: DurationFormat = "decimal_hours",
): DurationPart[] {
  const normalizedSeconds = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;

  if (durationFormat === "hours_minutes") {
    const totalMinutes = Math.floor(normalizedSeconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours <= 0) {
      return [{ value: String(minutes), unit: "分钟" }];
    }

    if (minutes <= 0) {
      return [{ value: String(hours), unit: "小时" }];
    }

    return [
      { value: String(hours), unit: "小时" },
      { value: String(minutes), unit: "分钟" },
    ];
  }

  return [{ value: (normalizedSeconds / 3600).toFixed(1), unit: "小时" }];
}

export function formatDurationZh(
  totalSeconds: number,
  durationFormat: DurationFormat = "decimal_hours",
): string {
  return formatDurationPartsZh(totalSeconds, durationFormat)
    .map((part) => `${part.value}${part.unit}`)
    .join("");
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** A local 24-hour clock, `HH:MM` or `HH:MM:SS`; seconds are truncated, never rounded up. */
export function formatClock(date: Date | number, withSeconds: boolean): string {
  const value = typeof date === "number" ? new Date(date) : date;
  const clock = `${pad2(value.getHours())}:${pad2(value.getMinutes())}`;
  return withSeconds ? `${clock}:${pad2(value.getSeconds())}` : clock;
}

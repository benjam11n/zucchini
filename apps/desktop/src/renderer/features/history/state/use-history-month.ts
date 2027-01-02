import { useMemo } from "react";

import { useHistoryStore } from "@/renderer/features/history/state/history-store";
import { useWeeklyReviewStore } from "@/renderer/features/weekly-review/state/weekly-review-store";
import type { HistorySummaryDay } from "@/shared/domain/history";

/** The month on screen: the picked one, or the one of the open review. */
export function useHistoryMonth(): {
  days: HistorySummaryDay[];
  month: string;
  selectedDay: HistorySummaryDay | undefined;
} {
  const mode = useHistoryStore((store) => store.mode);
  const selection = useHistoryStore((store) => store.selection);
  const reviewStart = useWeeklyReviewStore((store) => store.review?.weekStart);
  const date = (mode === "review" && reviewStart) || selection;
  const year = Number(date.slice(0, 4));
  const yearHistory = useHistoryStore((store) => store.historyByYear[year]);
  const month = date.slice(0, 7);
  const days = useMemo(
    () => (yearHistory ?? []).filter((day) => day.date.startsWith(month)),
    [month, yearHistory]
  );

  return {
    days,
    month,
    selectedDay: days.find((day) => day.date === date) ?? days[0],
  };
}

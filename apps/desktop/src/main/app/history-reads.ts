import { buildInsightsDashboard } from "@/main/features/insights/builder";
import {
  buildHistoricalHabitsByDate,
  buildTodayPreviewSummary,
  buildTodayState,
  buildTodaySummaryPreview,
} from "@/main/features/today/state-builder";
import {
  buildWeeklyReview,
  buildWeeklyReviewOverview,
} from "@/main/features/weekly-review/builder";
import type { SqliteAppRepository } from "@/main/infra/persistence/sqlite-app-repository";
import type { Clock } from "@/shared/domain/clock";
import {
  addDays,
  endOfIsoWeek,
  getPreviousCompletedIsoWeek,
  startOfIsoWeek,
} from "@/shared/domain/date-key";
import type { FocusSession } from "@/shared/domain/focus-session";
import { toFocusMinutes } from "@/shared/domain/focus-session";
import { getHabitCategoryProgress, isDailyHabit } from "@/shared/domain/habit";
import type { HabitWithStatus } from "@/shared/domain/habit";
import type { HistoryDay, HistorySummaryDay } from "@/shared/domain/history";
import type {
  InsightsDashboard,
  InsightsRangeDays,
} from "@/shared/domain/insights";
import type { DailySummary } from "@/shared/domain/streak";
import type {
  WeeklyReview,
  WeeklyReviewOverview,
} from "@/shared/domain/weekly-review";

function getFocusMinutesByDate(
  sessions: readonly FocusSession[]
): Map<string, number> {
  const secondsByDate = new Map<string, number>();
  for (const { completedDate, durationSeconds } of sessions) {
    secondsByDate.set(
      completedDate,
      (secondsByDate.get(completedDate) ?? 0) + durationSeconds
    );
  }

  return new Map(
    [...secondsByDate].map(([date, seconds]) => [date, toFocusMinutes(seconds)])
  );
}

/** `summaries` are newest first. */
function buildHistorySummaries(
  repository: SqliteAppRepository,
  summaries: DailySummary[],
  todayPreview?: { date: string; habits: HabitWithStatus[] }
): HistorySummaryDay[] {
  const oldestDate = summaries.at(-1)?.date;
  const newestDate = summaries[0]?.date;
  if (!oldestDate || !newestDate) {
    return [];
  }

  const focusMinutesByDate = getFocusMinutesByDate(
    repository.focusSessions.listSessionsInRange(oldestDate, newestDate)
  );
  const habitsByDate = buildHistoricalHabitsByDate(
    repository.history.getDailyHistoricalHabitPeriodStatusesInRange(
      oldestDate,
      newestDate
    )
  );

  return summaries.map((summary) => {
    const dailyHabits =
      todayPreview && summary.date === todayPreview.date
        ? todayPreview.habits.filter(isDailyHabit)
        : (habitsByDate.get(summary.date) ?? []);

    return {
      categoryProgress: getHabitCategoryProgress(dailyHabits),
      date: summary.date,
      focusMinutes: focusMinutesByDate.get(summary.date) ?? 0,
      summary,
    };
  });
}

export function getHistoryYears(
  repository: SqliteAppRepository,
  clock: Clock
): number[] {
  return [
    ...new Set([
      Number(clock.todayKey().slice(0, 4)),
      ...repository.history.getSettledHistoryYears(),
    ]),
  ].toSorted((left, right) => right - left);
}

export function getHistorySummary(
  repository: SqliteAppRepository,
  clock: Clock,
  limit?: number
): HistorySummaryDay[] {
  const todayPreview = buildTodaySummaryPreview(repository, clock);

  return buildHistorySummaries(
    repository,
    [
      todayPreview.summary,
      ...repository.history.getSettledHistory(
        limit === undefined ? undefined : limit - 1
      ),
    ],
    todayPreview
  );
}

export function getHistorySummaryInRange(
  repository: SqliteAppRepository,
  clock: Clock,
  { endDate, startDate }: { endDate: string; startDate: string }
): HistorySummaryDay[] {
  const today = clock.todayKey();
  const includesToday = today >= startDate && today <= endDate;
  const todayPreview = includesToday
    ? buildTodaySummaryPreview(repository, clock)
    : undefined;
  const summaries = repository.history
    .getDailySummariesInRange(startDate, endDate)
    .filter(({ date }) => date !== today)
    .toReversed();
  if (todayPreview) {
    summaries.unshift(todayPreview.summary);
  }

  return buildHistorySummaries(repository, summaries, todayPreview);
}

export function getHistoryDay(
  repository: SqliteAppRepository,
  clock: Clock,
  date: string
): HistoryDay {
  const isToday = date === clock.todayKey();
  if (isToday) {
    const todayState = buildTodayState(repository, clock, {
      ensureStatusRows: false,
    });
    return {
      categoryProgress: getHabitCategoryProgress(
        todayState.habits.filter(isDailyHabit)
      ),
      date,
      focusMinutes: todayState.focusMinutes,
      focusQuotaGoals: todayState.focusQuotaGoals,
      habits: todayState.habits,
      summary: buildTodayPreviewSummary(todayState, clock.now().toISOString()),
    };
  }

  const [summary] = repository.history.getDailySummariesInRange(date, date);
  if (!summary) {
    throw new Error(`History day ${date} was not found.`);
  }

  const focusMinutesByDate = getFocusMinutesByDate(
    repository.focusSessions.listSessionsInRange(date, date)
  );
  const habitsByDate = buildHistoricalHabitsByDate(
    repository.history.getHistoricalHabitPeriodStatusesOverlappingRange(
      date,
      date
    )
  );
  const habits = habitsByDate.get(date) ?? [];

  return {
    categoryProgress: getHabitCategoryProgress(habits.filter(isDailyHabit)),
    date,
    focusMinutes: focusMinutesByDate.get(date) ?? 0,
    focusQuotaGoals:
      repository.history.getHistoricalFocusQuotaGoalsWithStatus(date),
    habits,
    summary,
  };
}

function getPeriodRecords(
  repository: SqliteAppRepository,
  start: string,
  end: string
) {
  return {
    dailySummaries: repository.history.getDailySummariesInRange(start, end),
    focusSessions: repository.focusSessions.listSessionsInRange(start, end),
    habitStatuses: repository.history.getHabitPeriodStatusesEndingInRange(
      start,
      end
    ),
  };
}

export function getWeeklyReviewOverview(
  repository: SqliteAppRepository,
  clock: Clock
): WeeklyReviewOverview {
  const { firstDate, latestDate } = repository.history.getTrackedDateRange();
  const latestWeek = getPreviousCompletedIsoWeek(clock.todayKey());

  if (!firstDate || !latestDate || latestDate < latestWeek.weekStart) {
    return { availableWeeks: [], latestReview: null, trend: [] };
  }

  return buildWeeklyReviewOverview(
    getPeriodRecords(repository, startOfIsoWeek(firstDate), latestWeek.weekEnd)
  );
}

export function getWeeklyReview(
  repository: SqliteAppRepository,
  date: string
): WeeklyReview {
  const weekStart = startOfIsoWeek(date);

  return buildWeeklyReview({
    ...getPeriodRecords(repository, weekStart, endOfIsoWeek(weekStart)),
    weekStart,
  });
}

export function getInsightsDashboard(
  repository: SqliteAppRepository,
  clock: Clock,
  rangeDays: InsightsRangeDays = 30
): InsightsDashboard {
  const today = clock.todayKey();
  const records = getPeriodRecords(
    repository,
    addDays(today, -rangeDays * 2),
    addDays(today, -1)
  );
  const activeHabitIds = new Set(
    repository.habits.getHabits().map(({ id }) => id)
  );

  return buildInsightsDashboard({
    ...records,
    habitStatuses: records.habitStatuses.filter(({ habitId }) =>
      activeHabitIds.has(habitId)
    ),
    nowDate: today,
    rangeDays,
    streak: repository.streaks.getPersistedStreakState(),
    timezone: clock.timezone(),
  });
}

import type { SqliteAppRepository } from "@/main/infra/persistence/sqlite-app-repository";
import type { CategoryStreak } from "@/shared/domain/category-streak";
import type { Clock } from "@/shared/domain/clock";
import { addDays } from "@/shared/domain/date-key";
import type { DayStatusKind } from "@/shared/domain/day-status";
import { toFocusMinutes } from "@/shared/domain/focus-session";
import { HABIT_CATEGORY_SLOTS, isDailyHabit } from "@/shared/domain/habit";
import type { HabitCategory, HabitWithStatus } from "@/shared/domain/habit";
import type { HabitCarryover } from "@/shared/domain/habit-carryover";
import { toHabitWithStatus } from "@/shared/domain/habit-period-status-snapshot";
import type { HabitPeriodStatusSnapshot } from "@/shared/domain/habit-period-status-snapshot";
import type { HabitStreak } from "@/shared/domain/habit-streak";
import type { DailySummary } from "@/shared/domain/streak";
import { previewOpenDay } from "@/shared/domain/streak-engine";
import type { HabitStatusPatch } from "@/shared/read-models/habit-status-patch";
import type { TodayState } from "@/shared/read-models/today-state";

export function buildHistoricalHabitsByDate(
  statuses: HabitPeriodStatusSnapshot[]
): Map<string, HabitWithStatus[]> {
  const habitsByDate = new Map<string, HabitWithStatus[]>();
  const sortedStatuses = statuses.toSorted(
    (left, right) =>
      left.sortOrder - right.sortOrder || left.habitId - right.habitId
  );

  for (const status of sortedStatuses) {
    const habit = toHabitWithStatus(status);
    for (
      let date = status.periodStart;
      date <= status.periodEnd;
      date = addDays(date, 1)
    ) {
      let habitsForDate = habitsByDate.get(date);
      if (!habitsForDate) {
        habitsForDate = [];
        habitsByDate.set(date, habitsForDate);
      }
      habitsForDate.push(habit);
    }
  }

  return habitsByDate;
}

function buildHabitStreaks(
  repository: SqliteAppRepository,
  dailyHabits: HabitWithStatus[],
  dayStatus: DayStatusKind | null
): Record<number, HabitStreak> {
  const persistedById = new Map(
    repository.streaks
      .getPersistedHabitStreakStates(dailyHabits.map(({ id }) => id))
      .map((state) => [state.habitId, state])
  );

  return Object.fromEntries(
    dailyHabits.map(({ completed, id }) => {
      const settled = persistedById.get(id);
      const currentStreak =
        (settled?.currentStreak ?? 0) + (completed && !dayStatus ? 1 : 0);

      return [
        id,
        {
          bestStreak: Math.max(settled?.bestStreak ?? 0, currentStreak),
          currentStreak,
        },
      ];
    })
  );
}

function buildCategoryStreaks(
  repository: SqliteAppRepository,
  dailyHabits: HabitWithStatus[],
  dayStatus: DayStatusKind | null,
  habitCarryovers: HabitCarryover[]
): Record<HabitCategory, CategoryStreak> {
  const persistedByCategory = new Map(
    repository.streaks
      .getPersistedCategoryStreakStates()
      .map((state) => [state.category, state])
  );

  return Object.fromEntries(
    HABIT_CATEGORY_SLOTS.map(({ value: category }) => {
      const settled = persistedByCategory.get(category);
      const settledStreak = settled?.currentStreak ?? 0;
      const habits = dailyHabits.filter((habit) => habit.category === category);
      const isBlocked =
        settledStreak > 0 &&
        habitCarryovers.some(
          (carryover) => carryover.category === category && !carryover.completed
        );
      const isComplete =
        dayStatus !== "rest" &&
        dayStatus !== "sick" &&
        habits.length > 0 &&
        habits.every(({ completed }) => completed) &&
        !isBlocked;
      const currentStreak = settledStreak + (isComplete ? 1 : 0);

      return [
        category,
        {
          bestStreak: Math.max(settled?.bestStreak ?? 0, currentStreak),
          category,
          currentStreak,
        },
      ];
    })
  ) as Record<HabitCategory, CategoryStreak>;
}

function readTodayProgress(
  repository: SqliteAppRepository,
  today: string,
  ensureStatusRows: boolean
) {
  if (ensureStatusRows) {
    repository.history.ensureStatusRowsForDate(today);
  }

  const habits = repository.history.getHabitsWithStatus(today);
  const dailyHabits = habits.filter(isDailyHabit);
  const dayStatus = repository.history.getDayStatus(today)?.kind ?? null;
  const habitCarryovers = repository.history.getHabitCarryoversForDate(today);
  const settledStreak = repository.streaks.getPersistedStreakState();
  const allCompleted =
    dailyHabits.length > 0 &&
    dailyHabits.every(({ completed }) => completed) &&
    (settledStreak.currentStreak === 0 ||
      habitCarryovers.every(({ completed }) => completed));
  const streak = {
    ...settledStreak,
    ...previewOpenDay(settledStreak, allCompleted, dayStatus),
  };

  return { dailyHabits, dayStatus, habitCarryovers, habits, streak };
}

export function buildHabitStatusPatch(
  repository: SqliteAppRepository,
  clock: Clock,
  habitId: number
): HabitStatusPatch {
  const { dailyHabits, dayStatus, habitCarryovers, habits, streak } =
    readTodayProgress(repository, clock.todayKey(), false);
  const habit = habits.find(({ id }) => id === habitId);
  if (!habit) {
    throw new Error(`Habit ${habitId} is not scheduled for today.`);
  }

  return {
    categoryStreaks: buildCategoryStreaks(
      repository,
      dailyHabits,
      dayStatus,
      habitCarryovers
    ),
    habit,
    streak,
  };
}

export function buildTodaySummaryPreview(
  repository: SqliteAppRepository,
  clock: Clock
): { date: string; habits: HabitWithStatus[]; summary: DailySummary } {
  const today = clock.todayKey();
  const { dailyHabits, dayStatus, habits, streak } = readTodayProgress(
    repository,
    today,
    false
  );
  const allCompleted =
    dailyHabits.length > 0 && dailyHabits.every((habit) => habit.completed);

  return {
    date: today,
    habits,
    summary: {
      allCompleted,
      completedAt: allCompleted ? clock.now().toISOString() : null,
      date: today,
      dayStatus,
      freezeUsed: false,
      streakCountAfterDay: streak.currentStreak,
    },
  };
}

export function buildTodayState(
  repository: SqliteAppRepository,
  clock: Clock,
  options: { ensureStatusRows?: boolean } = {}
): TodayState {
  const today = clock.todayKey();
  const { dailyHabits, dayStatus, habitCarryovers, habits, streak } =
    readTodayProgress(repository, today, options.ensureStatusRows ?? true);
  const focusSeconds = repository.focusSessions
    .listSessionsInRange(today, today)
    .reduce((total, session) => total + session.durationSeconds, 0);

  return {
    categoryStreaks: buildCategoryStreaks(
      repository,
      dailyHabits,
      dayStatus,
      habitCarryovers
    ),
    date: today,
    dayStatus,
    focusMinutes: toFocusMinutes(focusSeconds),
    focusQuotaGoals: repository.history.getFocusQuotaGoalsWithStatus(today),
    habitCarryovers,
    habitStreaks: buildHabitStreaks(repository, dailyHabits, dayStatus),
    habits,
    settings: repository.settings.getSettings(),
    streak,
  };
}

export function buildTodayPreviewSummary(
  todayState: TodayState,
  nowIso: string
): DailySummary {
  const dailyHabits = todayState.habits.filter(isDailyHabit);
  const allCompleted =
    dailyHabits.length > 0 && dailyHabits.every((habit) => habit.completed);

  return {
    allCompleted,
    completedAt: allCompleted ? nowIso : null,
    date: todayState.date,
    dayStatus: todayState.dayStatus,
    freezeUsed: false,
    streakCountAfterDay: todayState.streak.currentStreak,
  };
}

import type { SqliteAppRepository } from "@/main/infra/persistence/sqlite-app-repository";
import type { Clock } from "@/shared/domain/clock";
import { addDays } from "@/shared/domain/date-key";
import type { DayStatusKind } from "@/shared/domain/day-status";
import { HABIT_CATEGORY_SLOTS, isDailyHabit } from "@/shared/domain/habit";
import type { StreakState } from "@/shared/domain/streak";
import { settleClosedDay } from "@/shared/domain/streak-engine";

interface StreakCounter {
  bestStreak: number;
  currentStreak: number;
  lastEvaluatedDate: string | null;
}

type DayOutcome = "complete" | "missed" | "neutral";

const EMPTY_STREAK: StreakCounter = {
  bestStreak: 0,
  currentStreak: 0,
  lastEvaluatedDate: null,
};

function getNextDate(
  { lastEvaluatedDate }: StreakCounter,
  firstTrackedDate: string
): string {
  return lastEvaluatedDate ? addDays(lastEvaluatedDate, 1) : firstTrackedDate;
}

function advanceStreak<TState extends StreakCounter>(
  state: TState,
  date: string,
  outcome: DayOutcome
): TState {
  if (outcome === "neutral") {
    return { ...state, lastEvaluatedDate: date };
  }

  const currentStreak = outcome === "complete" ? state.currentStreak + 1 : 0;
  return {
    ...state,
    bestStreak: Math.max(state.bestStreak, currentStreak),
    currentStreak,
    lastEvaluatedDate: date,
  };
}

/** Advances each streak through its unevaluated days, up to yesterday. */
function catchUpStreaks<TState extends StreakCounter>(
  states: TState[],
  firstTrackedDate: string,
  yesterday: string,
  readDay: (date: string) => (state: TState) => DayOutcome
): TState[] {
  let current = states;
  let [date] = states
    .map((state) => getNextDate(state, firstTrackedDate))
    .toSorted();

  while (date && date <= yesterday) {
    const day = date;
    const getOutcome = readDay(day);
    current = current.map((state) =>
      getNextDate(state, firstTrackedDate) > day
        ? state
        : advanceStreak(state, day, getOutcome(state))
    );
    date = addDays(day, 1);
  }

  return current;
}

function readClosedDay({ history }: SqliteAppRepository, date: string) {
  history.ensureStatusRowsForDate(date);
  const [summary] = history.getDailySummariesInRange(date, date);

  return {
    dayStatus: summary
      ? summary.dayStatus
      : (history.getDayStatus(date)?.kind ?? null),
    freezeUsed: summary?.freezeUsed ?? false,
    incompleteCarryovers: history
      .getHabitCarryoversForDate(date)
      .filter(({ completed }) => !completed),
  };
}

function saveChangedStreaks<TState>(
  persisted: readonly TState[],
  next: readonly TState[],
  save: (changed: TState[]) => void
): void {
  const persistedSet = new Set(persisted);
  const changed = next.filter((state) => !persistedSet.has(state));
  if (changed.length > 0) {
    save(changed);
  }
}

function syncHabitStreaks(
  repository: SqliteAppRepository,
  firstTrackedDate: string,
  yesterday: string
): void {
  const habitIds = repository.habits
    .getHabits()
    .filter(isDailyHabit)
    .map(({ id }) => id);
  if (habitIds.length === 0) {
    return;
  }

  const persisted = repository.streaks.getPersistedHabitStreakStates(habitIds);
  const persistedById = new Map(
    persisted.map((state) => [state.habitId, state])
  );
  // Without any saved streaks, every habit is backfilled from its history.
  const newStreak = {
    ...EMPTY_STREAK,
    lastEvaluatedDate: persisted.length === 0 ? null : yesterday,
  };
  const states = habitIds.map(
    (habitId) =>
      persistedById.get(habitId) ?? {
        ...newStreak,
        habitId,
      }
  );

  const next = catchUpStreaks(states, firstTrackedDate, yesterday, (date) => {
    const { dayStatus, freezeUsed, incompleteCarryovers } = readClosedDay(
      repository,
      date
    );
    const habitById = new Map(
      repository.history
        .getHabitsWithStatus(date)
        .map((habit) => [habit.id, habit])
    );
    const incompleteCarryoverIds = new Set(
      incompleteCarryovers.map(({ id }) => id)
    );

    return ({ currentStreak, habitId }) => {
      const habit = habitById.get(habitId);
      if (dayStatus || freezeUsed || !habit) {
        return "neutral";
      }

      const isBlocked =
        currentStreak > 0 && incompleteCarryoverIds.has(habitId);
      return habit.completed && !isBlocked ? "complete" : "missed";
    };
  });

  saveChangedStreaks(persisted, next, (changed) =>
    repository.streaks.savePersistedHabitStreakStates(changed)
  );
}

function syncCategoryStreaks(
  repository: SqliteAppRepository,
  firstTrackedDate: string,
  yesterday: string
): void {
  const persisted = repository.streaks.getPersistedCategoryStreakStates();
  const persistedByCategory = new Map(
    persisted.map((state) => [state.category, state])
  );
  const states = HABIT_CATEGORY_SLOTS.map(
    ({ value: category }) =>
      persistedByCategory.get(category) ?? {
        ...EMPTY_STREAK,
        category,
      }
  );

  const next = catchUpStreaks(states, firstTrackedDate, yesterday, (date) => {
    const { dayStatus, incompleteCarryovers } = readClosedDay(repository, date);
    const habitsByCategory = Map.groupBy(
      repository.history.getDailyHistoricalHabitPeriodStatusesInRange(
        date,
        date
      ),
      ({ category }) => category
    );
    const blockedCategories = new Set(
      incompleteCarryovers.map(({ category }) => category)
    );

    return ({ category, currentStreak }) => {
      const categoryHabits = habitsByCategory.get(category) ?? [];
      if (
        dayStatus === "rest" ||
        dayStatus === "sick" ||
        categoryHabits.length === 0
      ) {
        return "neutral";
      }

      const isBlocked = currentStreak > 0 && blockedCategories.has(category);
      if (categoryHabits.every(({ completed }) => completed) && !isBlocked) {
        return "complete";
      }

      return dayStatus === "rescheduled" ? "neutral" : "missed";
    };
  });

  saveChangedStreaks(persisted, next, (changed) =>
    repository.streaks.savePersistedCategoryStreakStates(changed)
  );
}

/** Carries unfinished habits to the next day and returns the day's status. */
function settleDayStatus(
  { history }: SqliteAppRepository,
  date: string,
  hasUnfinishedHabit: boolean,
  hasIncompleteCarryover: boolean
): DayStatusKind | null {
  const kind = history.getDayStatus(date)?.kind ?? null;
  if (kind === "rest" || kind === "sick") {
    return kind;
  }

  const settledAt = `${date}T23:59:59.000`;
  if (hasUnfinishedHabit) {
    history.createHabitCarryovers(date, addDays(date, 1), settledAt);
  }

  // A day can only be rescheduled once: its own carryovers must be done.
  if (hasUnfinishedHabit && !hasIncompleteCarryover) {
    history.setDayStatus(date, "rescheduled", settledAt);
    return "rescheduled";
  }

  if (kind === "rescheduled") {
    history.clearDayStatus(date);
  }
  return null;
}

function settleDay(
  repository: SqliteAppRepository,
  state: StreakState,
  date: string
): StreakState {
  const { history } = repository;
  history.ensureStatusRowsForDate(date);
  const habits = history.getHabitsWithStatus(date).filter(isDailyHabit);
  const hasUnfinishedHabit = habits.some(({ completed }) => !completed);
  const hasIncompleteCarryover = history
    .getHabitCarryoversForDate(date)
    .some(({ completed }) => !completed);
  const dayStatus = settleDayStatus(
    repository,
    date,
    hasUnfinishedHabit,
    hasIncompleteCarryover
  );

  if (habits.length === 0 && !hasIncompleteCarryover && !dayStatus) {
    return { ...state, lastEvaluatedDate: date };
  }

  const [existingSummary] = history.getDailySummariesInRange(date, date);
  const next = settleClosedDay(state, {
    allCompleted:
      habits.length > 0 &&
      !hasUnfinishedHabit &&
      (!hasIncompleteCarryover || state.currentStreak === 0),
    completedAt: existingSummary?.completedAt ?? `${date}T23:59:59.000`,
    dayStatus,
  });
  history.saveDailySummary({
    allCompleted: next.allCompleted,
    completedAt: next.completedAt,
    date,
    dayStatus: next.dayStatus,
    freezeUsed: next.freezeUsed,
    streakCountAfterDay: next.currentStreak,
  });

  return {
    availableFreezes: next.availableFreezes,
    bestStreak: next.bestStreak,
    currentStreak: next.currentStreak,
    lastEvaluatedDate: date,
  };
}

/** Settles every unprocessed day up to yesterday. */
export function syncRollingState(
  repository: SqliteAppRepository,
  clock: Clock
): void {
  const today = clock.todayKey();
  repository.history.ensureStatusRowsForDate(today);

  const { firstDate } = repository.history.getTrackedDateRange();
  if (!firstDate) {
    return;
  }

  const yesterday = addDays(today, -1);
  let state = repository.streaks.getPersistedStreakState();
  let date = getNextDate(state, firstDate);

  if (date <= yesterday) {
    for (; date <= yesterday; date = addDays(date, 1)) {
      state = settleDay(repository, state, date);
    }
    repository.streaks.savePersistedStreakState(state);
  }

  syncHabitStreaks(repository, firstDate, yesterday);
  syncCategoryStreaks(repository, firstDate, yesterday);
}

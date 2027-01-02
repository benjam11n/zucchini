import { and, asc, desc, eq, isNull } from "drizzle-orm";

import { habitPausePeriods, habits } from "@/main/infra/db/schema";
import type { SqliteDatabaseClient } from "@/main/infra/db/sqlite-client";
import {
  normalizeHabitTargetCount,
  normalizeHabitWeekdays,
} from "@/shared/domain/habit";
import type {
  Habit,
  HabitCategory,
  HabitFrequency,
  HabitPausePeriod,
  HabitWeekday,
} from "@/shared/domain/habit";

import { mapHabit } from "./mappers";

interface NewHabit {
  category: HabitCategory;
  frequency: HabitFrequency;
  name: string;
  selectedWeekdays?: HabitWeekday[] | null | undefined;
  targetCount?: number | null | undefined;
}

function serializeHabitWeekdays(
  selectedWeekdays: readonly HabitWeekday[] | null | undefined
): string | null {
  const weekdays = normalizeHabitWeekdays(selectedWeekdays);
  return weekdays ? JSON.stringify(weekdays) : null;
}

export class SqliteHabitsRepository {
  private readonly client: SqliteDatabaseClient;

  constructor(client: SqliteDatabaseClient) {
    this.client = client;
  }

  getHabits(): Habit[] {
    const activePauses = this.client.db
      .select({
        habitId: habitPausePeriods.habitId,
        pausedAt: habitPausePeriods.pausedAt,
      })
      .from(habitPausePeriods)
      .where(isNull(habitPausePeriods.resumedAt))
      .orderBy(desc(habitPausePeriods.pausedAt), desc(habitPausePeriods.id))
      .all();
    const pausedAtByHabitId = new Map<number, string>();
    for (const { habitId, pausedAt } of activePauses) {
      if (!pausedAtByHabitId.has(habitId)) {
        pausedAtByHabitId.set(habitId, pausedAt);
      }
    }

    return this.client.db
      .select()
      .from(habits)
      .where(eq(habits.isArchived, false))
      .orderBy(asc(habits.sortOrder), asc(habits.id))
      .all()
      .map((row) =>
        mapHabit({ ...row, pausedAt: pausedAtByHabitId.get(row.id) ?? null })
      );
  }

  getHabitById(habitId: number): Habit | null {
    const row = this.client.db
      .select()
      .from(habits)
      .where(and(eq(habits.id, habitId), eq(habits.isArchived, false)))
      .get();
    if (!row) {
      return null;
    }

    const activePause = this.client.db
      .select({ pausedAt: habitPausePeriods.pausedAt })
      .from(habitPausePeriods)
      .where(
        and(
          eq(habitPausePeriods.habitId, habitId),
          isNull(habitPausePeriods.resumedAt)
        )
      )
      .orderBy(desc(habitPausePeriods.pausedAt), desc(habitPausePeriods.id))
      .limit(1)
      .get();

    return mapHabit({ ...row, pausedAt: activePause?.pausedAt ?? null });
  }

  getPausePeriods(): HabitPausePeriod[] {
    return this.client.db.select().from(habitPausePeriods).all();
  }

  getPausePeriodsForHabit(habitId: number): HabitPausePeriod[] {
    return this.client.db
      .select()
      .from(habitPausePeriods)
      .where(eq(habitPausePeriods.habitId, habitId))
      .all();
  }

  insertHabit(habit: NewHabit, createdAt: string): number {
    return this.client.db
      .insert(habits)
      .values({
        category: habit.category,
        createdAt,
        frequency: habit.frequency,
        name: habit.name,
        selectedWeekdays: serializeHabitWeekdays(habit.selectedWeekdays),
        sortOrder: 0,
        targetCount: normalizeHabitTargetCount(
          habit.frequency,
          habit.targetCount
        ),
      })
      .returning({ id: habits.id })
      .get().id;
  }

  private updateHabit(
    habitId: number,
    values: Partial<typeof habits.$inferInsert>
  ): void {
    this.client.db
      .update(habits)
      .set(values)
      .where(eq(habits.id, habitId))
      .run();
  }

  renameHabit(habitId: number, name: string): void {
    this.updateHabit(habitId, { name });
  }

  updateHabitCategory(habitId: number, category: HabitCategory): void {
    this.updateHabit(habitId, { category });
  }

  updateHabitFrequency(
    habitId: number,
    frequency: HabitFrequency,
    targetCount: number | null | undefined
  ): void {
    this.updateHabit(habitId, {
      frequency,
      selectedWeekdays: null,
      targetCount: normalizeHabitTargetCount(frequency, targetCount),
    });
  }

  updateHabitTargetCount(habitId: number, targetCount: number): void {
    const habit = this.getHabitById(habitId);
    if (habit) {
      this.updateHabit(habitId, {
        targetCount: normalizeHabitTargetCount(habit.frequency, targetCount),
      });
    }
  }

  updateHabitWeekdays(
    habitId: number,
    selectedWeekdays: HabitWeekday[] | null
  ): void {
    this.updateHabit(habitId, {
      selectedWeekdays: serializeHabitWeekdays(selectedWeekdays),
    });
  }

  pauseHabit(habitId: number, pausedAt: string): void {
    const habit = this.getHabitById(habitId);
    if (habit && !habit.pausedAt) {
      this.client.db
        .insert(habitPausePeriods)
        .values({ habitId, pausedAt })
        .run();
    }
  }

  resumeHabit(habitId: number, resumedAt: string): void {
    this.client.db
      .update(habitPausePeriods)
      .set({ resumedAt })
      .where(
        and(
          eq(habitPausePeriods.habitId, habitId),
          isNull(habitPausePeriods.resumedAt)
        )
      )
      .run();
  }

  setHabitArchived(habitId: number, isArchived: boolean): void {
    this.updateHabit(habitId, { isArchived });
  }

  reorderHabits(habitIds: number[]): void {
    for (const [sortOrder, habitId] of habitIds.entries()) {
      this.updateHabit(habitId, { sortOrder });
    }
  }
}

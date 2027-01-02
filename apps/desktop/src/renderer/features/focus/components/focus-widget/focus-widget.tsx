import { Pause, Play, RotateCcw, SkipForward, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useFocusTimer } from "@/renderer/features/focus/hooks/use-focus-timer";
import { useFocusTimerNow } from "@/renderer/features/focus/hooks/use-focus-timer-now";
import { formatTimerLabel } from "@/renderer/features/focus/lib/focus-timer-state";
import { isFinalMinute } from "@/renderer/features/focus/lib/focus-timer-view-model";
import { useFocusStore } from "@/renderer/features/focus/state/focus-store";
import {
  resetFocusTimer,
  skipBreak,
  toggleFocusTimer,
} from "@/renderer/features/focus/state/focus-timer-actions";
import { HabitActivityRingGlyph } from "@/renderer/shared/components/app/activity-ring/habit-activity-ring-glyph/habit-activity-ring-glyph";
import { Button } from "@/renderer/shared/components/ui/button";
import { useKeyboardShortcut } from "@/renderer/shared/hooks/use-keyboard-shortcut";
import { useThemeMode } from "@/renderer/shared/hooks/use-theme-mode";
import { cn } from "@/renderer/shared/lib/class-names";
import { HabitCategoryPreferencesProvider } from "@/renderer/shared/providers/habit-category-preferences";
import { getHabitCategoryProgress } from "@/shared/domain/habit";
import { createDefaultAppSettings } from "@/shared/domain/settings";
import type { TodayState } from "@/shared/read-models/today-state";

const DRAG_STYLE = { WebkitAppRegion: "drag" } as CSSProperties;
const NO_DRAG_STYLE = { WebkitAppRegion: "no-drag" } as CSSProperties;
const DEFAULT_SETTINGS = createDefaultAppSettings();

function getMillisecondsUntilTomorrow(): number {
  const now = new Date();
  return new Date(now).setHours(24, 0, 0, 0) - now.getTime();
}

/** Refreshes when shown, on day rollover, or when today's state changes. */
function useTodaySnapshot(): TodayState | null {
  const [todayState, setTodayState] = useState<TodayState | null>(null);

  useEffect(() => {
    let midnightTimer = 0;
    const load = async () => {
      setTodayState(await window.desktop.query({ type: "today.get" }));
    };
    const scheduleMidnightRefresh = () => {
      midnightTimer = window.setTimeout(() => {
        void load();
        scheduleMidnightRefresh();
      }, getMillisecondsUntilTomorrow());
    };
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void load();
      }
    };

    void load();
    scheduleMidnightRefresh();
    const unsubscribe = window.desktop.onTodayStateChanged(() => void load());
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearTimeout(midnightTimer);
      unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return todayState;
}

/** Keeps the window as large as the widget in it. */
function useWidgetWindow() {
  const widgetRef = useRef<HTMLElement>(null);

  useEffect(() => {
    document.body.dataset["view"] = "widget";
    document.documentElement.dataset["view"] = "widget";

    const widget = widgetRef.current;
    if (!widget) {
      return;
    }

    const resizeObserver = new ResizeObserver(() => {
      const { height, width } = widget.getBoundingClientRect();
      void window.desktop.resizeFocusWidget(
        Math.ceil(width),
        Math.ceil(height)
      );
    });
    resizeObserver.observe(widget);
    return () => resizeObserver.disconnect();
  }, []);

  return widgetRef;
}

function FocusWidgetClock({ isBreak }: { isBreak: boolean }) {
  const timerState = useFocusTimerNow();

  return (
    <p
      className={cn(
        "min-w-14 text-lg leading-none font-black tracking-tight tabular-nums",
        isBreak && "text-muted-foreground",
        isFinalMinute(timerState) && "text-amber-300"
      )}
    >
      {formatTimerLabel(timerState.remainingMs)}
    </p>
  );
}

export function FocusWidget() {
  const widgetRef = useWidgetWindow();
  const todayState = useTodaySnapshot();
  const settings = todayState?.settings ?? DEFAULT_SETTINGS;
  const breakVariant = useFocusStore((store) => store.timerState.breakVariant);
  const phase = useFocusStore((store) => store.timerState.phase);
  const status = useFocusStore((store) => store.timerState.status);
  const isBreak = phase === "break";
  const isIdle = status === "idle";
  const categoryProgress = useMemo(
    () => getHabitCategoryProgress(todayState?.habits ?? []),
    [todayState?.habits]
  );

  const toggle = () => toggleFocusTimer(settings);
  const reset = () => {
    if (!isIdle) {
      void resetFocusTimer(settings);
    }
  };

  useFocusTimer(settings);
  useThemeMode(settings.themeMode);
  useKeyboardShortcut("Space", toggle);
  useKeyboardShortcut("KeyR", reset);

  return (
    <HabitCategoryPreferencesProvider
      preferences={settings.categoryPreferences}
    >
      <main className="flex h-screen w-screen items-center justify-center overflow-hidden bg-transparent text-foreground">
        <section
          className="flex min-w-max items-center gap-2 rounded-full border border-border bg-background px-2 py-1.5 shadow-[0_18px_44px_-22px_rgba(0,0,0,0.28)]"
          ref={widgetRef}
          style={DRAG_STYLE}
        >
          <FocusWidgetClock isBreak={isBreak} />

          {isBreak ? (
            <p className="rounded-full border border-border bg-muted px-2 py-0.5 text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
              {breakVariant} break
            </p>
          ) : null}

          <div
            className="flex items-center gap-1 rounded-lg border border-border bg-muted p-1"
            style={NO_DRAG_STYLE}
          >
            {status === "running" ? (
              <Button
                aria-label="Pause timer"
                onClick={toggle}
                size="icon-xs"
                variant="secondary"
              >
                <Pause className="size-3.5" />
              </Button>
            ) : (
              <Button
                aria-label={isIdle ? "Start timer" : "Resume timer"}
                onClick={toggle}
                size="icon-xs"
              >
                <Play className="size-3.5" />
              </Button>
            )}

            {isIdle ? null : (
              <Button
                aria-label="Reset timer"
                onClick={reset}
                size="icon-xs"
                variant="ghost"
              >
                <RotateCcw className="size-3.5" />
              </Button>
            )}

            {isBreak ? (
              <Button
                aria-label={`Skip ${breakVariant} break`}
                onClick={() => skipBreak(settings)}
                size="icon-xs"
                variant="ghost"
              >
                <SkipForward className="size-3.5" />
              </Button>
            ) : null}
          </div>

          <div className="px-0.5" style={NO_DRAG_STYLE}>
            <HabitActivityRingGlyph
              categoryProgress={categoryProgress}
              size={28}
            />
          </div>

          <Button
            aria-label="Close widget"
            onClick={() => window.close()}
            size="icon-xs"
            style={NO_DRAG_STYLE}
            variant="ghost"
          >
            <X className="size-3.5" />
          </Button>
        </section>
      </main>
    </HabitCategoryPreferencesProvider>
  );
}

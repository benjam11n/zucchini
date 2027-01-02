import { useEffect, useEffectEvent } from "react";

import { getFocusDurationMs } from "@/renderer/features/focus/lib/focus-timer-state";
import {
  addFocusSession,
  useFocusStore,
} from "@/renderer/features/focus/state/focus-store";
import {
  advanceFocusTimer,
  resetFocusTimer,
  showTimerState,
  toggleFocusTimer,
} from "@/renderer/features/focus/state/focus-timer-actions";
import type { PomodoroTimerSettings } from "@/shared/domain/settings";

const INSTANCE_ID = crypto.randomUUID();
const LEASE_TTL_MS = 2500;

/** Runs the timer. The main window and the widget both use it. */
export function useFocusTimer(settings: PomodoroTimerSettings): void {
  const status = useFocusStore((store) => store.timerState.status);
  const currentFocusDurationMs = useFocusStore(
    (store) => store.timerState.focusDurationMs
  );
  const getSettings = useEffectEvent(() => settings);

  useEffect(() => {
    const restoreTimerState = async () => {
      const savedState = await window.desktop.query({
        type: "focusTimer.getState",
      });
      if (savedState) {
        showTimerState(savedState);
      }
    };
    void restoreTimerState();

    const unsubscribers = [
      window.desktop.onFocusSessionRecorded(addFocusSession),
      window.desktop.onFocusTimerStateChanged((nextState) => {
        // This window hears its own changes too, sometimes after a newer one.
        if (
          nextState.lastUpdatedAt >=
          useFocusStore.getState().timerState.lastUpdatedAt
        ) {
          showTimerState(nextState);
        }
      }),
      window.desktop.onFocusTimerActionRequested(({ action }) => {
        if (action === "toggle") {
          toggleFocusTimer(getSettings());
        } else {
          void resetFocusTimer(getSettings());
        }
      }),
    ];

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
  }, []);

  const focusDurationMs = getFocusDurationMs(settings);
  useEffect(() => {
    if (status === "idle" && currentFocusDurationMs !== focusDurationMs) {
      useFocusStore.setState(({ timerState }) => ({
        timerState: {
          ...timerState,
          focusDurationMs,
          remainingMs: focusDurationMs,
        },
      }));
    }
  }, [currentFocusDurationMs, focusDurationMs, status]);

  useEffect(() => {
    if (status !== "running") {
      return;
    }

    let isTicking = false;
    const tick = async () => {
      if (isTicking) {
        return;
      }

      isTicking = true;
      try {
        // Only one window may finish a cycle.
        if (
          await window.desktop.claimFocusTimerLeadership(
            INSTANCE_ID,
            LEASE_TTL_MS
          )
        ) {
          await advanceFocusTimer(getSettings());
        }
      } finally {
        isTicking = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), 1000);

    return () => {
      window.clearInterval(timer);
      void window.desktop.releaseFocusTimerLeadership(INSTANCE_ID);
    };
  }, [status]);
}

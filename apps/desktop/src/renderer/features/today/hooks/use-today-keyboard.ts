import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { create } from "zustand";

import type { KeyboardRowProps } from "@/renderer/shared/components/ui/habit-list-item";

export interface TodayKeyboardRow {
  id: string;
  isComplete: boolean;
  kind: "checklist" | "periodic";
  onActivate: () => void;
  onDecrement?: () => void;
}

const NEVER_FOCUS_FROM =
  "input, textarea, select, [contenteditable='true'], [role='dialog']";

/** Kept outside React component state so hovering rows never re-renders Today. */
export const useTodayKeyboardHintStore = create<{
  kind: TodayKeyboardRow["kind"] | null;
}>()(() => ({ kind: null }));

function focusRow(rowId: string): void {
  document
    .querySelector<HTMLElement>(`[data-keyboard-row="${rowId}"]`)
    ?.focus();
}

/** Arrow keys and N move between the rows, which must be in screen order. */
export function useTodayKeyboard(rows: TodayKeyboardRow[]) {
  const [activeRowId, setActiveRowId] = useState<string | null>(null);
  const focusedKindRef = useRef<TodayKeyboardRow["kind"] | null>(null);
  const hoveredKindRef = useRef<TodayKeyboardRow["kind"] | null>(null);
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const activeIndex = Math.max(
    0,
    rows.findIndex(({ id }) => id === activeRowId)
  );

  const syncHintKind = () => {
    const nextKind = hoveredKindRef.current ?? focusedKindRef.current;
    if (useTodayKeyboardHintStore.getState().kind !== nextKind) {
      useTodayKeyboardHintStore.setState({ kind: nextKind });
    }
  };

  const moveFocus = (offset: -1 | 1, mustBeIncomplete = false) => {
    for (let step = 1; step <= rows.length; step += 1) {
      const row = rows.at((activeIndex + offset * step) % rows.length);
      if (row && !(mustBeIncomplete && row.isComplete)) {
        focusRow(row.id);
        return;
      }
    }
  };

  const focusFirstRow = useEffectEvent(() => {
    if (rows[0] && !document.activeElement?.closest(NEVER_FOCUS_FROM)) {
      focusRow(rows[0].id);
    }
  });

  const handleWindowKeyDown = useEffectEvent(
    (event: globalThis.KeyboardEvent) => {
      if (
        event.key.toLowerCase() === "n" &&
        !(event.altKey || event.ctrlKey || event.metaKey) &&
        !(event.target as Element).closest?.(NEVER_FOCUS_FROM) &&
        !document.querySelector("[role='dialog']")
      ) {
        event.preventDefault();
        moveFocus(event.shiftKey ? -1 : 1, true);
      }
    }
  );

  useEffect(() => {
    focusFirstRow();

    const listener = (event: globalThis.KeyboardEvent) =>
      handleWindowKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => {
      window.removeEventListener("keydown", listener);
      useTodayKeyboardHintStore.setState({ kind: null });
    };
  }, []);

  const handleRowKeyDown = (event: KeyboardEvent, row: TodayKeyboardRow) => {
    // Leave the keys to a checkbox or button in the row that has the focus.
    if (event.currentTarget !== event.target) {
      return;
    }

    const actions: Record<string, (() => void) | undefined> = {
      " ": row.onActivate,
      ArrowDown: () => moveFocus(1),
      ArrowLeft: row.onDecrement,
      ArrowRight: row.kind === "periodic" ? row.onActivate : undefined,
      ArrowUp: () => moveFocus(-1),
      Enter: row.onActivate,
    };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  };

  const getRowProps = (rowId: string): KeyboardRowProps | undefined => {
    const row = rowById.get(rowId);

    return (
      row && {
        "data-keyboard-row": rowId,
        onBlur: () => {
          focusedKindRef.current = null;
          syncHintKind();
        },
        onFocus: () => {
          setActiveRowId(rowId);
          focusedKindRef.current = row.kind;
          syncHintKind();
        },
        onKeyDown: (event) => handleRowKeyDown(event, row),
        onMouseEnter: () => {
          hoveredKindRef.current = row.kind;
          syncHintKind();
        },
        onMouseLeave: () => {
          hoveredKindRef.current = null;
          syncHintKind();
        },
        tabIndex: rows[activeIndex] === row ? 0 : -1,
      }
    );
  };

  return { getRowProps };
}

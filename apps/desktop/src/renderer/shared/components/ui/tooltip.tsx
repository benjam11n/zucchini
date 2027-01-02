import { Tooltip as TooltipPrimitive } from "radix-ui";
import { createContext, use } from "react";
import type { ReactElement, ReactNode } from "react";

import { cn } from "@/renderer/shared/lib/class-names";

const HasTooltipProviderContext = createContext(false);

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <HasTooltipProviderContext.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={0}>
        {children}
      </TooltipPrimitive.Provider>
    </HasTooltipProviderContext.Provider>
  );
}

interface TooltipProps {
  /** The element that shows the tooltip on hover and focus. */
  children: ReactElement;
  className?: string;
  content: ReactNode;
}

export function Tooltip({ children, className, content }: TooltipProps) {
  const hasProvider = use(HasTooltipProviderContext);
  const root = (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className={cn(
            "z-50 w-fit max-w-72 animate-in rounded-md bg-foreground px-3 py-1.5 text-xs text-background fade-in-0 zoom-in-95",
            className
          )}
          sideOffset={6}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );

  return hasProvider ? (
    root
  ) : (
    <TooltipPrimitive.Provider delayDuration={0}>
      {root}
    </TooltipPrimitive.Provider>
  );
}

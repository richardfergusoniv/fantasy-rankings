import type { CSSProperties, FocusEvent } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { UNDO_DURATION_MS } from "@/undo";
import "sonner/dist/styles.css";

/**
 * Sonner holds a toast's timer while the pointer is over the list, but not
 * while a toast or its Undo button has keyboard focus. Its only switch for
 * that hold is the list's own mouse enter and leave, so focus entering or
 * leaving the list is passed on as those events.
 */
function holdTimerWhileFocused(event: FocusEvent<HTMLDivElement>, entering: boolean) {
  const list = event.target instanceof Element ? event.target.closest("[data-sonner-toaster]") : null;
  if (!list) return;
  const other = event.relatedTarget instanceof Node ? event.relatedTarget : null;
  // Focus moving between two toasts stays inside the list: nothing changes.
  if (other && list.contains(other)) return;
  list.dispatchEvent(new MouseEvent(entering ? "mouseover" : "mouseout", { bubbles: true, relatedTarget: null }));
}

export function Toaster({ ...props }: ToasterProps) {
  return (
    <div
      className="contents"
      onFocus={(event) => holdTimerWhileFocused(event, true)}
      onBlur={(event) => holdTimerWhileFocused(event, false)}
    >
      <Sonner
        theme="light"
        className="toaster"
        position="bottom-center"
        duration={UNDO_DURATION_MS}
        offset="calc(70px + env(safe-area-inset-bottom))"
        mobileOffset="calc(70px + env(safe-area-inset-bottom))"
        style={{
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as CSSProperties}
        {...props}
      />
    </div>
  );
}

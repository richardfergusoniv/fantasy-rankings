import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Tab } from "../dashboard-types";
import type { ProjectedView, TradeMode } from "../dashboard-url";
import {
  COMMAND_PAGES,
  commandOptionId,
  filterCommandItems,
  type CommandItem,
  type CommandLeagueItem,
  type CommandPlayerItem,
} from "./command-palette";

/** The visible way into the command bar, for anyone without a keyboard shortcut. */
export function CommandTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="command-trigger" onClick={onClick} aria-label="Search pages, leagues and players" title="Search" aria-haspopup="dialog">
      <Search className="size-[18px]" aria-hidden="true" />
    </button>
  );
}

function scrollActiveIntoView(node: HTMLLIElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

export function CommandBar({
  open,
  onOpenChange,
  leagues,
  players,
  onSelectPage,
  onSelectAllLeagues,
  onSelectPlayer,
  onSelectLeague,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leagues: CommandLeagueItem[];
  players: CommandPlayerItem[];
  onSelectPage: (tab: Tab, options?: { tradeMode?: TradeMode; projectedView?: ProjectedView }) => void;
  onSelectAllLeagues: () => void;
  onSelectPlayer: (playerId: string) => void;
  onSelectLeague: (leagueId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(
    () => filterCommandItems(query, { pages: COMMAND_PAGES, leagues, players }),
    [leagues, players, query],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    setActiveIndex(0);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= results.length) setActiveIndex(Math.max(0, results.length - 1));
  }, [activeIndex, results.length]);

  const activeItem = results[activeIndex] ?? null;

  function selectItem(item: CommandItem) {
    onOpenChange(false);
    switch (item.kind) {
      case "page":
        if (item.tab === null) onSelectAllLeagues();
        else onSelectPage(item.tab, item.tradeMode || item.projectedView ? { tradeMode: item.tradeMode, projectedView: item.projectedView } : undefined);
        break;
      case "player":
        onSelectPlayer(item.id);
        break;
      case "league":
        onSelectLeague(item.id);
        break;
      default: {
        const unreachable: never = item;
        return unreachable;
      }
    }
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length === 0) return;
      setActiveIndex((index) => (index + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length === 0) return;
      setActiveIndex((index) => (index - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Home" && results.length > 0) {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End" && results.length > 0) {
      event.preventDefault();
      setActiveIndex(results.length - 1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeItem) selectItem(activeItem);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="command-bar-dialog"
        aria-describedby="command-bar-description"
        // Open on the search box, not the close button that comes first in the dialog.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <DialogCloseButton label="Close command bar" />
        <DialogHeader className="command-bar-header pr-8">
          <DialogTitle>Jump to</DialogTitle>
          <DialogDescription id="command-bar-description" className="sr-only">
            Search pages, leagues, and players. Use arrow keys and Enter to select.
          </DialogDescription>
        </DialogHeader>
        {/* Combobox: focus stays in the search box while the arrow keys move
            the active option, which the box names with aria-activedescendant. */}
        <input
          ref={inputRef}
          className="command-bar-input"
          type="search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls="command-bar-results"
          aria-activedescendant={activeItem ? commandOptionId(activeItem) : undefined}
          aria-autocomplete="list"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="Search pages, leagues, players…"
          aria-label="Command search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <ul id="command-bar-results" className="command-bar-results" role="listbox" aria-label="Command results">
          {results.map((item, index) => {
            const secondary = item.kind === "page" ? "Page" : item.kind === "league" ? "League" : item.position;
            const id = commandOptionId(item);
            return (
              <li
                key={id}
                id={id}
                role="option"
                aria-selected={index === activeIndex}
                className={index === activeIndex ? "is-active" : undefined}
                ref={index === activeIndex ? scrollActiveIntoView : undefined}
                // Keep focus in the search box so the keyboard keeps working after a click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectItem(item)}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className="command-bar-result-label">{item.label}</span>
                <span className="command-bar-result-meta">{secondary}</span>
              </li>
            );
          })}
        </ul>
        {/* Always mounted so a screen reader hears the count change as you type. */}
        <p className={results.length === 0 ? "command-bar-empty" : "sr-only"} role="status">
          {results.length === 0 ? "No matches." : `${results.length} ${results.length === 1 ? "result" : "results"}.`}
        </p>
      </DialogContent>
    </Dialog>
  );
}

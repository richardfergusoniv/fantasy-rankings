import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { CHAT_MAX_INPUT_CHARS } from "../../../api/_lib/chat-config";
import { api } from "../api";
import { getSessionUserId } from "../supabase";
import { CloseGlyph, PlusGlyph } from "../components/glyphs";
import { EmptyState } from "../components/state-blocks";
import { showUndoToast } from "../dashboard-shared";
import { chatSession } from "../lib/chat-session-store";
import { ChatMarkdown } from "./chat-markdown";

type ChatListItem = {
  id: string;
  title: string;
  updatedAt: string;
};

/** One-tap starters for an empty chat; they fill the box so the user can edit before sending. */
const CHAT_SUGGESTIONS = [
  "Who should I start at flex this week?",
  "Who should I target in a trade?",
  "Which waiver pickups help my roster most?",
  "How does my team stack up against my opponent?",
] as const;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ChatPanel({
  horizon = null,
  leagueId = null,
  variant = "page",
  suggestions = CHAT_SUGGESTIONS,
  initialQuestion = null,
}: {
  /** Ranking horizon the user is viewing — chat explains that window's scores. */
  horizon?: "week" | "ros" | "dynasty" | null;
  /** League the user is viewing — sent per turn so the model defaults to it. */
  leagueId?: string | null;
  /** "sheet" keeps past chats behind a History toggle so the thread has the room. */
  variant?: "page" | "sheet";
  suggestions?: readonly string[];
  /** Asked once, as soon as the panel opens (an Assistant card's follow-up). */
  initialQuestion?: string | null;
}) {
  const listId = useId();
  const inputId = useId();
  const queryClient = useQueryClient();
  // The conversation lives in a store outside this panel, so closing the
  // sheet (which unmounts it) keeps the thread, the draft and a pending answer.
  const session = useSyncExternalStore(chatSession.subscribe, chatSession.getState, chatSession.getState);
  const { chatId, messages, draft, sending, unavailable, error, loadingChat, hiddenChatIds } = session;
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const composerFirstRectRef = useRef<DOMRect | null>(null);
  const hadMessagesRef = useRef(messages.length > 0);

  const inputRef = useRef<HTMLInputElement | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const isSheet = variant === "sheet";
  const hasMessages = messages.length > 0;

  const viewerId = useQuery({
    queryKey: ["auth-user-id"],
    queryFn: getSessionUserId,
    staleTime: 60_000,
    retry: false,
  });

  // A conversation belongs to the user who had it: a different user starts empty.
  useEffect(() => {
    if (viewerId.data !== undefined) chatSession.claim(viewerId.data);
  }, [viewerId.data]);

  // The store refetches the saved-chat list through this, including for an
  // answer that arrives while the sheet is closed.
  useEffect(() => {
    chatSession.onChatsChanged(() => queryClient.invalidateQueries({ queryKey: ["chat-list"] }));
  }, [queryClient]);

  const availability = useQuery({
    queryKey: ["chat-availability", viewerId.data ?? "anon"],
    queryFn: () => api.getChatAvailability(),
    staleTime: 60_000,
    retry: false,
    enabled: Boolean(viewerId.data),
  });

  const chatsQuery = useQuery({
    queryKey: ["chat-list", viewerId.data ?? "anon"],
    queryFn: () => api.listChats(),
    staleTime: 30_000,
    retry: false,
    enabled:
      Boolean(viewerId.data)
      && availability.isSuccess
      && availability.data.available !== false
      && !unavailable,
  });

  useEffect(() => {
    if (availability.data && !availability.data.available) chatSession.markUnavailable();
  }, [availability.data]);

  useEffect(() => {
    if (!hasMessages) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, sending, hasMessages]);

  // The composer slides between its empty and active positions. Store
  // listeners run before React re-renders, so this reads where the composer
  // sits just before the thread appears or empties.
  useEffect(() => chatSession.subscribe(() => {
    if ((chatSession.getState().messages.length > 0) === hadMessagesRef.current) return;
    composerFirstRectRef.current = composerRef.current?.getBoundingClientRect() ?? null;
  }), []);

  useLayoutEffect(() => {
    const flipped = hasMessages !== hadMessagesRef.current;
    hadMessagesRef.current = hasMessages;
    const first = composerFirstRectRef.current;
    composerFirstRectRef.current = null;
    const el = composerRef.current;
    if (!flipped || !first || !el || prefersReducedMotion()) return;
    const last = el.getBoundingClientRect();
    const dy = first.top - last.top;
    if (Math.abs(dy) < 1) return;
    el.style.transition = "none";
    el.style.transform = `translateY(${dy}px)`;
    void el.offsetHeight;
    el.style.transition = "transform 180ms cubic-bezier(.2, .7, .2, 1)";
    el.style.transform = "";
    const clear = (event?: TransitionEvent) => {
      if (event && (event.target !== el || event.propertyName !== "transform")) return;
      el.style.transition = "";
      el.style.transform = "";
      if (event) el.removeEventListener("transitionend", clear);
    };
    el.addEventListener("transitionend", clear);
    return () => {
      el.removeEventListener("transitionend", clear);
      clear();
    };
  }, [hasMessages]);

  function send(question?: string) {
    void chatSession.send({ question, horizon, leagueId });
  }

  // An Assistant card's follow-up is asked once, the first time the panel is
  // ready, in a chat of its own rather than on the end of the one left open.
  const askedInitial = useRef(false);
  useEffect(() => {
    if (!initialQuestion || askedInitial.current || sending || unavailable || loadingChat) return;
    askedInitial.current = true;
    chatSession.startNewChat();
    void chatSession.send({ question: initialQuestion, horizon, leagueId });
  }, [initialQuestion, sending, unavailable, loadingChat, horizon, leagueId]);

  function applySuggestion(text: string) {
    chatSession.setDraft(text);
    inputRef.current?.focus();
  }

  // Deletes waiting out their undo window. The toast is drawn outside the sheet, where the dialog's focus
  // trap keeps keyboard and screen-reader users from reaching it, so the same Undo is offered in the panel.
  const [pendingDeletes, setPendingDeletes] = useState<Array<{ id: string; title: string; undo: () => void }>>([]);
  function deleteChat(chat: ChatListItem) {
    const removal = chatSession.removeChat(chat.id);
    if (!removal) return;
    const settle = () => setPendingDeletes((items) => items.filter((item) => item.id !== chat.id));
    const undo = () => { removal.undo(); settle(); };
    setPendingDeletes((items) => [...items.filter((item) => item.id !== chat.id), { id: chat.id, title: chat.title, undo }]);
    // Nothing is deleted until the toast goes away without Undo.
    showUndoToast("Chat deleted", undo, { onCommit: () => { settle(); void removal.commit(); } });
  }

  if (unavailable || (availability.isSuccess && !availability.data.available)) {
    return (
      <section className="chat-panel chat-panel-unavailable" aria-label="Chat">
        <EmptyState
          title="Ask isn’t set up here yet"
          detail="No chat model is connected to this site, so questions can’t be answered. The rest of the app works as usual."
        />
      </section>
    );
  }

  const chats: ChatListItem[] = (chatsQuery.data?.chats ?? []).filter((chat) => !hiddenChatIds.includes(chat.id));
  const noSavedChats = chatsQuery.isSuccess && chats.length === 0;

  return (
    <section className={`chat-panel${isSheet ? " is-sheet" : ""}`} aria-label="Chat">
      <div className="chat-sidebar">
        <button
          type="button"
          className="chat-new"
          onClick={() => { chatSession.startNewChat(); setHistoryOpen(false); inputRef.current?.focus(); }}
          disabled={sending || loadingChat}
        >
          <PlusGlyph /> New chat
        </button>
        {isSheet ? (
          <button
            type="button"
            className="chat-new"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            History
          </button>
        ) : null}
        {chatsQuery.isError ? (
          <div className="chat-history-status" role="alert">
            <p className="chat-error">Could not load chats.</p>
            <Button
              type="button"
              variant="secondary"
              disabled={chatsQuery.isFetching}
              onClick={() => void chatsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {chatsQuery.isError || (isSheet && !historyOpen) ? null : pendingDeletes.map((item) => (
          <div key={item.id} className="chat-history-status" role="status">
            <p>Deleted “{item.title}”</p>
            <Button type="button" variant="secondary" onClick={item.undo}>Undo</Button>
          </div>
        ))}
        {chatsQuery.isError || (isSheet && !historyOpen) ? null : noSavedChats ? (
          // The page layout has no History button; its sidebar just stays empty.
          isSheet ? <EmptyState title="No saved chats yet" detail="Ask a question and the chat is saved here." /> : null
        ) : (
          <ul className="chat-history" aria-label="Past chats">
            {chats.map((chat) => {
              const active = chat.id === chatId;
              return (
                <li key={chat.id} className={`chat-history-item${active ? " is-active" : ""}`}>
                  <button
                    type="button"
                    className="chat-history-open"
                    onClick={() => { void chatSession.openChat(chat.id); setHistoryOpen(false); }}
                    disabled={sending || loadingChat}
                    aria-current={active ? "true" : undefined}
                  >
                    {chat.title}
                  </button>
                  <button
                    type="button"
                    className="chat-history-delete"
                    aria-label={`Delete ${chat.title}`}
                    disabled={sending || loadingChat}
                    onClick={() => deleteChat(chat)}
                  >
                    <CloseGlyph />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className={`chat-main${hasMessages ? " is-active" : " is-empty"}`}>
        {hasMessages ? null : (
          <div className="chat-intro">
            <h2>Ask about your league</h2>
            <p>Lineups, trades, waivers and matchups, answered from your leagues’ data.</p>
          </div>
        )}
        <div className="chat-thread" id={listId} role="log" aria-live="polite" aria-relevant="additions">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`chat-bubble chat-bubble-${message.role}`}
            >
              {message.role === "assistant" ? <ChatMarkdown text={message.content} /> : <p>{message.content}</p>}
            </div>
          ))}
          {sending ? (
            <div className="chat-status">
              <p>Thinking…</p>
              <Button type="button" variant="outline" size="sm" onClick={() => { chatSession.cancelSend(); inputRef.current?.focus(); }}>
                Stop
              </Button>
            </div>
          ) : null}
          {error ? <p className="chat-error error-shake" role="alert">{error}</p> : null}
          <div ref={bottomRef} />
        </div>
        <form
          ref={composerRef}
          className="chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <label className="sr-only" htmlFor={inputId}>Message</label>
          {/* Never disabled: a disabled box drops focus (and the phone keyboard) on
              every send. The next question can be typed while this one is answered. */}
          <input
            id={inputId}
            ref={inputRef}
            className="chat-input"
            placeholder="Ask about your team…"
            value={draft}
            onChange={(event) => chatSession.setDraft(event.target.value)}
            maxLength={CHAT_MAX_INPUT_CHARS}
            enterKeyHint="send"
            autoComplete="off"
          />
          <Button type="submit" disabled={sending || loadingChat || !draft.trim()} aria-label="Send">
            Send
          </Button>
        </form>
        {hasMessages ? null : (
          <ul className="chat-suggestions" aria-label="Suggested questions">
            {suggestions.map((text) => (
              <li key={text}>
                <button type="button" disabled={sending || loadingChat} onClick={() => applySuggestion(text)}>{text}</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

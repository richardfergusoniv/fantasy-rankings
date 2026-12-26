import { CHAT_MAX_HISTORY_MESSAGES, CHAT_MAX_INPUT_CHARS } from "../../../api/_lib/chat-config";

/**
 * The Ask conversation, held outside the sheet. The sheet is mounted only
 * while it is open, so anything kept in the panel's own state (the thread, the
 * typed draft, a question still being answered) was lost on every close. This
 * store outlives the panel: closing and reopening shows the same conversation,
 * and an answer that lands while the sheet is closed is there on reopen.
 */

export type ChatRole = "user" | "assistant";

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
};

export type ChatSessionState = {
  /** Signed-in user the conversation belongs to; a different user starts empty. */
  ownerId: string | null;
  chatId: string | null;
  messages: ChatMessage[];
  draft: string;
  sending: boolean;
  loadingChat: boolean;
  /** The server has no chat model configured. */
  unavailable: boolean;
  error: string | null;
  /** Chats removed from History whose undo toast is still up. */
  hiddenChatIds: string[];
};

export type ChatHorizon = "week" | "ros" | "dynasty" | null;

export type ChatSessionDeps = {
  postChat: (
    args: {
      message: string;
      history: Array<{ role: ChatRole; content: string }>;
      chatId?: string;
      clientMessageId: string;
      horizon?: ChatHorizon;
      leagueId?: string | null;
    },
    signal: AbortSignal,
  ) => Promise<{ chatId: string; reply: string }>;
  getChat: (args: { id: string }) => Promise<{
    chat: { id: string; messages: Array<{ id: string; role: ChatRole; content: string }> };
  }>;
  deleteChat: (args: { id: string }) => Promise<unknown>;
  /** True when the browser reports no network connection. */
  isOffline?: () => boolean;
  /** How long to wait for an answer before giving up. */
  timeoutMs?: number;
  /** How long opening a saved chat may take before the wait is given up. */
  openTimeoutMs?: number;
  newMessageKey?: () => string;
};

/**
 * The chat function is cut off at about 60 seconds, so an answer that has not
 * arrived a little after that is not coming.
 */
export const CHAT_REQUEST_TIMEOUT_MS = 75_000;
/** Opening a saved chat is one database read, so it gets far less time than a model answer. */
export const CHAT_OPEN_TIMEOUT_MS = 20_000;

export type ChatFailure = {
  /** "timeout" when the client gave up waiting; "network" when fetch itself failed. */
  kind: "timeout" | "network" | "response";
  code?: string;
  status?: number;
  serverMessage?: string;
  offline?: boolean;
};

/** What went wrong with a send, and what to do next, in plain words. */
export function chatErrorMessage(failure: ChatFailure): string {
  const { code = "", status = 0 } = failure;
  if (failure.kind === "timeout") {
    return "No answer after more than a minute, so the wait was stopped. Your question is back in the box: send it again.";
  }
  if (failure.offline) {
    return "You’re offline. Reconnect, then send your question again.";
  }
  if (failure.kind === "network") {
    return "Couldn’t reach the server. Check your connection, then send your question again.";
  }
  if (code === "chat_not_found") {
    return "This chat no longer exists. Send your question again to start a new one.";
  }
  if (code === "chat_upstream_denied") {
    // The server names the cause (key, credits, refusal, missing model).
    return failure.serverMessage || "The chat model couldn’t answer this request.";
  }
  if (code === "chat_upstream_unavailable") {
    return "The chat model is busy. Try again shortly.";
  }
  if (code === "chat_turn_in_progress") {
    // The first attempt is still running. The kept key makes the next send replay its answer.
    return "Still working on that message. Send it again in a moment.";
  }
  if (status === 429 || code === "rate_limited") {
    return "Too many questions. Try again in a few minutes.";
  }
  if (status === 401) {
    return "Your sign-in has expired. Sign in again, then send your question.";
  }
  if (status === 504 || status === 408) {
    return "The answer took too long and was cut off. Send it again, or ask something narrower.";
  }
  if (status >= 500) {
    return "The server had a problem answering. Your question is back in the box: send it again in a moment.";
  }
  return "Your question couldn’t be sent. It is back in the box: send it again.";
}

/** Read the fields `api.postChat` attaches to a thrown error. */
export function chatFailureFromError(err: unknown, offline: boolean): ChatFailure {
  const fields = err && typeof err === "object" ? (err as { code?: unknown; status?: unknown; serverMessage?: unknown }) : {};
  const code = typeof fields.code === "string" ? fields.code : undefined;
  const status = typeof fields.status === "number" ? fields.status : undefined;
  const serverMessage = typeof fields.serverMessage === "string" ? fields.serverMessage : undefined;
  // fetch rejects with a TypeError when the request never got an HTTP response.
  const kind = status === undefined && err instanceof TypeError ? "network" : "response";
  return { kind, code, status, serverMessage, offline: offline && status === undefined };
}

export function historyForRequest(messages: readonly ChatMessage[]): Array<{ role: ChatRole; content: string }> {
  return messages
    .slice(-CHAT_MAX_HISTORY_MESSAGES)
    .map((item) => ({
      role: item.role,
      content: item.content.slice(0, CHAT_MAX_INPUT_CHARS),
    }))
    .filter((item) => item.content.length > 0);
}

function newId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Idempotency key for a sent message. The server stores it as the message
 * row's primary key across every user, so it must be collision-proof, not
 * just unique within this panel.
 */
function defaultMessageKey(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${newId()}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

function emptyState(ownerId: string | null): ChatSessionState {
  return {
    ownerId,
    chatId: null,
    messages: [],
    draft: "",
    sending: false,
    loadingChat: false,
    unavailable: false,
    error: null,
    hiddenChatIds: [],
  };
}

type Run = { controller: AbortController; text: string; key: string; chatId: string | null; timedOut: boolean };

/** A chat taken out of History: `undo` puts it back, `commit` deletes it for good. */
export type PendingChatRemoval = { undo: () => void; commit: () => Promise<void> };

export type ChatSession = ReturnType<typeof createChatSession>;

export function createChatSession(deps: ChatSessionDeps) {
  const timeoutMs = deps.timeoutMs ?? CHAT_REQUEST_TIMEOUT_MS;
  const messageKey = deps.newMessageKey ?? defaultMessageKey;
  let state = emptyState(null);
  const listeners = new Set<() => void>();
  // The send being waited on. Cleared by Stop and by a reset, which is how a
  // late response knows it is no longer wanted.
  let run: Run | null = null;
  // Bumped on every reset so async work started for one user never lands in another's session.
  let generation = 0;
  // Idempotency key of the last failed send, kept so re-sending the same
  // text reuses the key and the server replays the stored turn instead of
  // duplicating the message or the model call.
  let failedSend: { text: string; key: string; chatId: string | null } | null = null;
  let chatsChanged: (() => unknown) | null = null;

  function set(patch: Partial<ChatSessionState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function notifyChatsChanged(): unknown {
    return chatsChanged?.();
  }

  function reset(ownerId: string | null = state.ownerId) {
    generation += 1;
    run?.controller.abort();
    run = null;
    failedSend = null;
    state = emptyState(ownerId);
    for (const listener of [...listeners]) listener();
  }

  function dropFailedMessage(failed: Run): Partial<ChatSessionState> {
    failedSend = { text: failed.text, key: failed.key, chatId: failed.chatId };
    return {
      sending: false,
      messages: state.messages.filter((item) => item.id !== failed.key),
      // Put the text back in the box so it can be sent again as written (the kept key only replays the same text).
      draft: state.draft || failed.text,
    };
  }

  async function send(options: { question?: string; horizon?: ChatHorizon; leagueId?: string | null } = {}): Promise<void> {
    const fromDraft = options.question === undefined;
    const text = (options.question ?? state.draft).trim().slice(0, CHAT_MAX_INPUT_CHARS);
    if (!text || state.sending || state.unavailable || state.loadingChat) return;
    const chatId = state.chatId;
    // Reuse the key only for the same text in the same conversation: a retry
    // from New chat or another chat is a new question, not a replay.
    const key = failedSend && failedSend.text === text && failedSend.chatId === chatId
      ? failedSend.key
      : messageKey();
    const history = historyForRequest(state.messages);
    const current: Run = { controller: new AbortController(), text, key, chatId, timedOut: false };
    run = current;
    set({
      error: null,
      draft: fromDraft ? "" : state.draft,
      messages: [...state.messages, { id: key, role: "user", content: text }],
      sending: true,
    });
    const timer = setTimeout(() => {
      current.timedOut = true;
      current.controller.abort();
    }, timeoutMs);
    try {
      const result = await deps.postChat(
        {
          message: text,
          history,
          chatId: chatId ?? undefined,
          clientMessageId: key,
          horizon: options.horizon,
          leagueId: options.leagueId,
        },
        current.controller.signal,
      );
      if (run !== current) return;
      run = null;
      failedSend = null;
      set({
        sending: false,
        chatId: result.chatId,
        messages: [...state.messages, { id: newId(), role: "assistant", content: result.reply }],
      });
      void notifyChatsChanged();
    } catch (err) {
      if (run !== current) return;
      run = null;
      const failure: ChatFailure = current.timedOut
        ? { kind: "timeout" }
        : chatFailureFromError(err, deps.isOffline?.() ?? false);
      const restored = dropFailedMessage(current);
      if (failure.code === "chat_unavailable") {
        set({ ...restored, unavailable: true });
        return;
      }
      if (failure.code === "chat_not_found") {
        failedSend = null;
        set({ ...restored, chatId: null, messages: [], error: chatErrorMessage(failure) });
        void notifyChatsChanged();
        return;
      }
      set({ ...restored, error: chatErrorMessage(failure) });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stop waiting for the answer and hand the question back to the composer. */
  function cancelSend() {
    const current = run;
    if (!current) return;
    run = null;
    current.controller.abort();
    set({ ...dropFailedMessage(current), error: null });
  }

  /** Clears the thread. The typed draft is the user's, so it stays. */
  function startNewChat() {
    if (state.sending || state.loadingChat) return;
    failedSend = null;
    set({ chatId: null, messages: [], error: null });
  }

  // Identifies the saved-chat load in flight; a load that timed out is no longer the current one, so its late answer is ignored.
  let openToken = 0;
  async function openChat(id: string): Promise<void> {
    if (state.loadingChat || state.sending || id === state.chatId) return;
    failedSend = null;
    const startedIn = generation;
    const token = ++openToken;
    const isCurrent = () => startedIn === generation && token === openToken;
    set({ loadingChat: true, error: null });
    // The loading state outlives the sheet, so a request that never settles must not leave Ask locked.
    const timer = setTimeout(() => {
      if (!isCurrent()) return;
      openToken += 1;
      set({ loadingChat: false, error: "Opening that chat took too long. Try again." });
    }, deps.openTimeoutMs ?? CHAT_OPEN_TIMEOUT_MS);
    try {
      const result = await deps.getChat({ id });
      if (!isCurrent()) return;
      set({
        loadingChat: false,
        chatId: result.chat.id,
        messages: result.chat.messages.map((item) => ({ id: item.id, role: item.role, content: item.content })),
      });
    } catch {
      if (!isCurrent()) return;
      set({ loadingChat: false, error: "Couldn’t open that chat. Check your connection and try again." });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Take a chat out of History without deleting it yet. The caller shows an
   * undo toast: `undo` restores it, `commit` (the toast expiring) deletes it.
   */
  function removeChat(id: string): PendingChatRemoval | null {
    if (state.hiddenChatIds.includes(id) || state.sending || state.loadingChat) return null;
    const startedIn = generation;
    const open = state.chatId === id ? { chatId: state.chatId, messages: state.messages } : null;
    if (open) failedSend = null;
    set({
      hiddenChatIds: [...state.hiddenChatIds, id],
      ...(open ? { chatId: null, messages: [], error: null } : {}),
    });
    let settled = false;
    const unhide = () => set({ hiddenChatIds: state.hiddenChatIds.filter((item) => item !== id) });
    return {
      undo: () => {
        if (settled) return;
        settled = true;
        if (startedIn !== generation) return;
        // Bring the open thread back only if nothing has replaced it since.
        const untouched = state.chatId === null && state.messages.length === 0 && !state.sending && !state.loadingChat;
        set({
          hiddenChatIds: state.hiddenChatIds.filter((item) => item !== id),
          ...(open && untouched ? open : {}),
        });
      },
      commit: async () => {
        if (settled) return;
        settled = true;
        if (startedIn !== generation) return;
        try {
          await deps.deleteChat({ id });
          // Refetch the list before un-hiding so the row does not flash back.
          await Promise.resolve(notifyChatsChanged()).catch(() => undefined);
          if (startedIn === generation) unhide();
        } catch {
          if (startedIn !== generation) return;
          unhide();
          set({ error: "Couldn’t delete that chat, so it is back in History. Try again." });
        }
      },
    };
  }

  return {
    getState: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Called when the signed-in user is known: a different user starts from nothing. */
    claim(ownerId: string | null) {
      if (ownerId === state.ownerId) return;
      // Nobody owned it yet (the sheet opened before the session was read):
      // what is here was typed by this user, so keep it.
      if (state.ownerId === null) set({ ownerId });
      else reset(ownerId);
    },
    reset,
    setDraft(text: string) {
      if (text !== state.draft) set({ draft: text.slice(0, CHAT_MAX_INPUT_CHARS) });
    },
    markUnavailable() {
      if (!state.unavailable) set({ unavailable: true });
    },
    /** How the store asks for the saved-chat list to be refetched. */
    onChatsChanged(handler: (() => unknown) | null) {
      chatsChanged = handler;
    },
    send,
    cancelSend,
    startNewChat,
    openChat,
    removeChat,
  };
}

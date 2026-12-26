import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_REQUEST_TIMEOUT_MS,
  chatErrorMessage,
  chatFailureFromError,
  createChatSession,
  type ChatSessionDeps,
} from "./chat-session";

type PostArgs = Parameters<ChatSessionDeps["postChat"]>[0];

/** A postChat the test resolves or rejects by hand; it rejects like fetch when aborted. */
function manualPost() {
  const calls: Array<{ args: PostArgs; signal: AbortSignal; resolve: (value: { chatId: string; reply: string }) => void; reject: (err: unknown) => void }> = [];
  const postChat: ChatSessionDeps["postChat"] = (args, signal) => new Promise((resolve, reject) => {
    calls.push({ args, signal, resolve, reject });
    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
  return { calls, postChat };
}

function sessionWith(overrides: Partial<ChatSessionDeps> = {}) {
  let n = 0;
  const post = manualPost();
  const deps: ChatSessionDeps = {
    postChat: post.postChat,
    getChat: async ({ id }) => ({ chat: { id, messages: [{ id: "m1", role: "user", content: "old question" }, { id: "m2", role: "assistant", content: "old answer" }] } }),
    deleteChat: async () => ({ ok: true }),
    newMessageKey: () => `key-${++n}`,
    ...overrides,
  };
  return { session: createChatSession(deps), calls: post.calls };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function apiError(status: number, code?: string, serverMessage?: string) {
  return Object.assign(new Error(`API ${status}`), { status, code, serverMessage });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("chat session", () => {
  it("keeps the thread, the draft and a pending answer with no panel subscribed", async () => {
    const { session, calls } = sessionWith();
    session.setDraft("first question");
    const unsubscribe = session.subscribe(() => undefined);
    void session.send();
    session.setDraft("next thought");
    // The sheet closes: nothing is listening any more.
    unsubscribe();
    expect(session.getState()).toMatchObject({ sending: true, draft: "next thought" });
    calls[0]!.resolve({ chatId: "chat-1", reply: "the answer" });
    await flush();
    expect(session.getState()).toMatchObject({ sending: false, chatId: "chat-1", draft: "next thought" });
    expect(session.getState().messages.map((item) => item.content)).toEqual(["first question", "the answer"]);
  });

  it("asks for the chat list to be refetched when an answer lands", async () => {
    const { session, calls } = sessionWith();
    const changed = vi.fn();
    session.onChatsChanged(changed);
    void session.send({ question: "hello" });
    calls[0]!.resolve({ chatId: "chat-1", reply: "hi" });
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("sends the horizon, league, history and chat id", async () => {
    const { session, calls } = sessionWith();
    void session.send({ question: "one", horizon: "ros", leagueId: "L1" });
    calls[0]!.resolve({ chatId: "chat-1", reply: "two" });
    await flush();
    void session.send({ question: "three", horizon: "ros", leagueId: "L1" });
    expect(calls[1]!.args).toMatchObject({
      message: "three",
      chatId: "chat-1",
      horizon: "ros",
      leagueId: "L1",
      history: [{ role: "user", content: "one" }, { role: "assistant", content: "two" }],
    });
  });

  it("New chat clears the thread but keeps the typed draft", async () => {
    const { session, calls } = sessionWith();
    void session.send({ question: "hello" });
    calls[0]!.resolve({ chatId: "chat-1", reply: "hi" });
    await flush();
    session.setDraft("half-typed follow-up");
    session.startNewChat();
    expect(session.getState()).toMatchObject({ chatId: null, messages: [], draft: "half-typed follow-up" });
  });

  it("Stop abandons the wait, puts the question back and ignores the late answer", async () => {
    const { session, calls } = sessionWith();
    session.setDraft("slow question");
    void session.send();
    expect(session.getState().draft).toBe("");
    session.cancelSend();
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(session.getState()).toMatchObject({ sending: false, draft: "slow question", messages: [], error: null });
    calls[0]!.resolve({ chatId: "chat-1", reply: "too late" });
    await flush();
    expect(session.getState()).toMatchObject({ chatId: null, messages: [] });
  });

  it("re-sending a stopped or failed question reuses its idempotency key", async () => {
    const { session, calls } = sessionWith();
    session.setDraft("same words");
    void session.send();
    session.cancelSend();
    void session.send();
    expect(calls[1]!.args.clientMessageId).toBe(calls[0]!.args.clientMessageId);
    calls[1]!.reject(apiError(500));
    await flush();
    session.setDraft("different words");
    void session.send();
    expect(calls[2]!.args.clientMessageId).not.toBe(calls[0]!.args.clientMessageId);
  });

  it("times out, restores the question and says so", async () => {
    vi.useFakeTimers();
    const { session, calls } = sessionWith();
    session.setDraft("will hang");
    void session.send();
    await vi.advanceTimersByTimeAsync(CHAT_REQUEST_TIMEOUT_MS + 1);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(session.getState()).toMatchObject({ sending: false, draft: "will hang", messages: [] });
    expect(session.getState().error).toBe(chatErrorMessage({ kind: "timeout" }));
  });

  it("restores the question after a failed send without overwriting newer typing", async () => {
    const { session, calls } = sessionWith();
    session.setDraft("question a");
    void session.send();
    calls[0]!.reject(apiError(500));
    await flush();
    expect(session.getState()).toMatchObject({ draft: "question a", messages: [], sending: false });
    expect(session.getState().error).toBe(chatErrorMessage({ kind: "response", status: 500 }));

    void session.send();
    session.setDraft("typed meanwhile");
    calls[1]!.reject(apiError(500));
    await flush();
    expect(session.getState().draft).toBe("typed meanwhile");
  });

  it("tells offline apart from a server error", async () => {
    const { session, calls } = sessionWith({ isOffline: () => true });
    void session.send({ question: "hello" });
    calls[0]!.reject(new TypeError("Failed to fetch"));
    await flush();
    expect(session.getState().error).toBe("You’re offline. Reconnect, then send your question again.");
  });

  it("marks chat unavailable when the server has no model", async () => {
    const { session, calls } = sessionWith();
    void session.send({ question: "hello" });
    calls[0]!.reject(apiError(503, "chat_unavailable"));
    await flush();
    expect(session.getState()).toMatchObject({ unavailable: true, error: null, draft: "hello" });
  });

  it("starts over when the open chat no longer exists", async () => {
    const { session, calls } = sessionWith();
    await session.openChat("chat-9");
    session.setDraft("follow-up");
    void session.send();
    calls[0]!.reject(apiError(404, "chat_not_found"));
    await flush();
    expect(session.getState()).toMatchObject({ chatId: null, messages: [], draft: "follow-up" });
  });

  it("drops everything, and any pending answer, when another user takes over", async () => {
    const { session, calls } = sessionWith();
    session.claim("user-a");
    session.setDraft("private draft");
    void session.send({ question: "private question" });
    session.claim("user-a");
    expect(session.getState().sending).toBe(true);
    session.claim("user-b");
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.resolve({ chatId: "chat-a", reply: "private answer" });
    await flush();
    expect(session.getState()).toMatchObject({ ownerId: "user-b", chatId: null, messages: [], draft: "", sending: false });
  });

  it("keeps what was typed before the signed-in user was known", () => {
    const { session } = sessionWith();
    session.setDraft("typed early");
    session.claim("user-a");
    expect(session.getState()).toMatchObject({ ownerId: "user-a", draft: "typed early" });
    session.reset(null);
    expect(session.getState()).toMatchObject({ ownerId: null, draft: "" });
  });
});

describe("removing a chat from History", () => {
  it("hides it at once and deletes it only on commit", async () => {
    const deleteChat = vi.fn(async () => ({ ok: true }));
    const { session } = sessionWith({ deleteChat });
    const changed = vi.fn();
    session.onChatsChanged(changed);
    const removal = session.removeChat("chat-1")!;
    expect(session.getState().hiddenChatIds).toEqual(["chat-1"]);
    expect(deleteChat).not.toHaveBeenCalled();
    await removal.commit();
    expect(deleteChat).toHaveBeenCalledWith({ id: "chat-1" });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(session.getState().hiddenChatIds).toEqual([]);
    // Undo after the delete is final does nothing.
    removal.undo();
    expect(deleteChat).toHaveBeenCalledTimes(1);
  });

  it("Undo restores the row and the open thread, and nothing is deleted", async () => {
    const deleteChat = vi.fn(async () => ({ ok: true }));
    const { session } = sessionWith({ deleteChat });
    await session.openChat("chat-1");
    const removal = session.removeChat("chat-1")!;
    expect(session.getState()).toMatchObject({ chatId: null, messages: [] });
    removal.undo();
    expect(session.getState()).toMatchObject({ chatId: "chat-1", hiddenChatIds: [] });
    expect(session.getState().messages).toHaveLength(2);
    await removal.commit();
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it("does not put the old thread back over a chat opened since", async () => {
    const { session } = sessionWith();
    await session.openChat("chat-1");
    const removal = session.removeChat("chat-1")!;
    await session.openChat("chat-2");
    removal.undo();
    expect(session.getState()).toMatchObject({ chatId: "chat-2", hiddenChatIds: [] });
  });

  it("puts the row back and says so when the delete fails", async () => {
    const { session } = sessionWith({ deleteChat: async () => { throw new Error("API 500"); } });
    const removal = session.removeChat("chat-1")!;
    await removal.commit();
    expect(session.getState().hiddenChatIds).toEqual([]);
    expect(session.getState().error).toMatch(/back in History/);
  });

  it("ignores a second delete of the same chat and a delete after a user switch", async () => {
    const deleteChat = vi.fn(async () => ({ ok: true }));
    const { session } = sessionWith({ deleteChat });
    session.claim("user-a");
    const removal = session.removeChat("chat-1")!;
    expect(session.removeChat("chat-1")).toBeNull();
    session.claim("user-b");
    await removal.commit();
    expect(deleteChat).not.toHaveBeenCalled();
  });
});

describe("chatErrorMessage", () => {
  it("keeps the rate-limit and upstream copy", () => {
    expect(chatErrorMessage({ kind: "response", status: 429 })).toBe("Too many questions. Try again in a few minutes.");
    expect(chatErrorMessage({ kind: "response", code: "rate_limited" })).toBe("Too many questions. Try again in a few minutes.");
    expect(chatErrorMessage({ kind: "response", code: "chat_upstream_unavailable" })).toBe("The chat model is busy. Try again shortly.");
    expect(chatErrorMessage({ kind: "response", code: "chat_upstream_denied", serverMessage: "Out of credits." })).toBe("Out of credits.");
    expect(chatErrorMessage({ kind: "response", code: "chat_turn_in_progress", status: 409 })).toMatch(/Still working/);
  });

  it("gives each failure its own cause", () => {
    const messages = [
      chatErrorMessage({ kind: "timeout" }),
      chatErrorMessage({ kind: "network", offline: true }),
      chatErrorMessage({ kind: "network" }),
      chatErrorMessage({ kind: "response", status: 401 }),
      chatErrorMessage({ kind: "response", status: 504 }),
      chatErrorMessage({ kind: "response", status: 500 }),
      chatErrorMessage({ kind: "response", status: 400 }),
    ];
    expect(new Set(messages).size).toBe(messages.length);
    for (const message of messages) expect(message).not.toBe("Chat request failed.");
  });

  it("reads a fetch TypeError as a network failure and an API error by its fields", () => {
    expect(chatFailureFromError(new TypeError("Failed to fetch"), false)).toMatchObject({ kind: "network", offline: false });
    expect(chatFailureFromError(new TypeError("Failed to fetch"), true)).toMatchObject({ kind: "network", offline: true });
    // The server answered, so the browser's offline flag is not the cause.
    expect(chatFailureFromError(apiError(429, "rate_limited"), true)).toMatchObject({ kind: "response", status: 429, code: "rate_limited", offline: false });
  });
});

describe("opening a saved chat", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("gives up on a request that never settles and ignores its late answer", async () => {
    vi.useFakeTimers();
    let resolveChat: (value: Awaited<ReturnType<ChatSessionDeps["getChat"]>>) => void = () => {};
    const { session } = sessionWith({
      openTimeoutMs: 1_000,
      getChat: () => new Promise((resolve) => { resolveChat = resolve; }),
    });
    const opening = session.openChat("stalled");
    expect(session.getState().loadingChat).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.getState().loadingChat).toBe(false);
    expect(session.getState().error).toBe("Opening that chat took too long. Try again.");

    // Ask is usable again, and the stalled request's answer does not replace what the user did next.
    session.startNewChat();
    resolveChat({ chat: { id: "stalled", messages: [{ id: "m1", role: "user", content: "late" }] } });
    await opening;
    expect(session.getState().chatId).toBeNull();
    expect(session.getState().messages).toEqual([]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { runChatAgent } from "./chat-agent.js";
import { GATEWAY_PRIMARY_MODEL } from "./chat-config.js";
import { ChatAgentTimeoutError, ChatProviderError } from "./chat-provider.js";

describe("runChatAgent", () => {
  it("runs a tool-calling loop with the gateway mocked", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string }>;
      };
      const last = body.messages[body.messages.length - 1];
      if (last?.role === "tool") {
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "You are in 1 league." } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: { name: "get_my_leagues", arguments: "{}" },
              }],
            },
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const dispatchTool = vi.fn(async () => ({ ok: true, leagues: [{ leagueId: "lg1" }] }));
    const result = await runChatAgent({
      apiKey: "test-gateway-key",
      userMessage: "What leagues am I in?",
      ctx: { userId: "u1", sleeperUserId: "s1" },
      fetchImpl,
      dispatchTool,
    });

    expect(dispatchTool).toHaveBeenCalledWith("get_my_leagues", {}, expect.any(Object));
    expect(result.reply).toBe("You are in 1 league.");
    expect(result.toolSteps).toBe(1);
    expect(result.model).toBe(GATEWAY_PRIMARY_MODEL);
  });

  it("omits tool_choice and provider routing params from the gateway payload", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(body).not.toHaveProperty("tool_choice");
      expect(body).not.toHaveProperty("provider");
      expect(body.tools).toBeDefined();
      expect(body.model).toBe(GATEWAY_PRIMARY_MODEL);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Plain payload." } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const result = await runChatAgent({
      apiKey: "test-gateway-key",
      userMessage: "Hi",
      ctx: { userId: "u1", sleeperUserId: "s1" },
      fetchImpl,
    });

    expect(result.reply).toBe("Plain payload.");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a transient gateway failure once within a step", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response("rate limited", { status: 429 });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Recovered answer." } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const result = await runChatAgent({
      apiKey: "test-gateway-key",
      userMessage: "Hi",
      ctx: { userId: "u1", sleeperUserId: "s1" },
      fetchImpl,
    });

    expect(result.reply).toBe("Recovered answer.");
    expect(result.model).toBe(GATEWAY_PRIMARY_MODEL);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    consoleSpy.mockRestore();
  });

  it("surfaces a gateway failure that does not recover", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchImpl = vi.fn(async () => new Response("upstream down", { status: 503 }));

    await expect(
      runChatAgent({
        apiKey: "test-gateway-key",
        userMessage: "Hi",
        ctx: { userId: "u1", sleeperUserId: "s1" },
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "ChatProviderError", status: 503 });
    // One attempt plus the single transient retry, then it gives up.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    consoleSpy.mockRestore();
  });

  it("does not retry a rejected gateway key", async () => {
    const fetchImpl = vi.fn(async () => new Response("bad key", { status: 401 }));

    await expect(
      runChatAgent({
        apiKey: "test-gateway-key",
        userMessage: "Hi",
        ctx: { userId: "u1", sleeperUserId: "s1" },
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(ChatProviderError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("answers every tool_call when the step budget is exhausted mid-message", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; tool_call_id?: string; content?: string | null }>;
      };
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "c1", type: "function", function: { name: "get_my_leagues", arguments: "{}" } },
                  { id: "c2", type: "function", function: { name: "get_my_leagues", arguments: "{}" } },
                  { id: "c3", type: "function", function: { name: "get_my_leagues", arguments: "{}" } },
                ],
              },
            }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const toolMsgs = body.messages.filter((item) => item.role === "tool");
      expect(toolMsgs).toHaveLength(3);
      expect(toolMsgs.map((item) => item.tool_call_id)).toEqual(["c1", "c2", "c3"]);
      expect(toolMsgs[2]?.content).toContain("Tool step limit reached");
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Partial answer." } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const dispatchTool = vi.fn(async () => ({ ok: true }));
    const result = await runChatAgent({
      apiKey: "test-gateway-key",
      userMessage: "Tell me everything",
      ctx: { userId: "u1", sleeperUserId: "s1" },
      fetchImpl,
      dispatchTool,
      maxToolSteps: 2,
    });

    expect(dispatchTool).toHaveBeenCalledTimes(2);
    expect(result.toolSteps).toBe(2);
    expect(result.reply).toBe("Partial answer.");
  });

  it("turns tool dispatch failures into tool results", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content?: string | null }>;
      };
      const last = body.messages[body.messages.length - 1];
      if (last?.role === "tool") {
        expect(String(last.content)).toContain("Tool failed");
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Data is temporarily unavailable." } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: { name: "get_trade_history", arguments: "{\"leagueId\":\"lg1\"}" },
              }],
            },
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const result = await runChatAgent({
      apiKey: "test-gateway-key",
      userMessage: "Recent trades?",
      ctx: { userId: "u1", sleeperUserId: "s1" },
      fetchImpl,
      dispatchTool: async () => {
        throw new Error("db down");
      },
    });

    expect(result.reply).toBe("Data is temporarily unavailable.");
  });

  it("propagates the agent deadline when a tool hangs", async () => {
    const fetchImpl = vi.fn(async () => new Response(
      JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call_1",
              type: "function",
              function: { name: "get_my_leagues", arguments: "{}" },
            }],
          },
        }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));

    await expect(
      runChatAgent({
        apiKey: "test-gateway-key",
        userMessage: "My leagues?",
        ctx: { userId: "u1", sleeperUserId: "s1" },
        fetchImpl,
        deadlineMs: 30,
        dispatchTool: () => new Promise(() => undefined),
      }),
    ).rejects.toBeInstanceOf(ChatAgentTimeoutError);
  });
});

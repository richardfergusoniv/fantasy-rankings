import { describe, expect, it } from "vitest";
import {
  CHAT_MAX_TOOL_STEPS,
  GATEWAY_PRIMARY_MODEL,
  readAiGatewayApiKey,
  resolveGatewayModel,
} from "./chat-config.js";

describe("chat-config", () => {
  it("allows up to eight tool steps under the 60s deadline", () => {
    expect(CHAT_MAX_TOOL_STEPS).toBe(8);
  });
});

describe("gateway config", () => {
  it("defaults to the DeepSeek V4.1 Flash gateway slug", () => {
    expect(GATEWAY_PRIMARY_MODEL).toBe("deepseek/deepseek-v4.1-flash");
    expect(resolveGatewayModel("")).toBe(GATEWAY_PRIMARY_MODEL);
    expect(resolveGatewayModel(undefined)).toBe(GATEWAY_PRIMARY_MODEL);
  });

  it("AI_GATEWAY_MODEL overrides the slug, trimmed", () => {
    expect(resolveGatewayModel(" deepseek/deepseek-v4.1-flash-1214 ")).toBe(
      "deepseek/deepseek-v4.1-flash-1214",
    );
  });

  it("reads the gateway key from env, trimmed, empty as unset", () => {
    expect(readAiGatewayApiKey({ AI_GATEWAY_API_KEY: " key " })).toBe("key");
    expect(readAiGatewayApiKey({ AI_GATEWAY_API_KEY: "  " })).toBeNull();
    expect(readAiGatewayApiKey({})).toBeNull();
  });
});

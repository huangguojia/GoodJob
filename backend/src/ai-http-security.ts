import type { ProviderNetworkPolicy } from "./provider-contract.js";
import {
  assertProviderBaseUrlAllowed,
  createProviderHttpClient
} from "./provider-http-client.js";
import { isLoopbackHostname } from "./provider-network-security.js";

const AI_HTTP_TIMEOUT_MS = 120_000;
const AI_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function aiNetworkPolicy(rawBaseUrl: string): ProviderNetworkPolicy {
  let baseUrl: URL;
  try {
    baseUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("AI Base URL 格式不正确");
  }
  const basePath = baseUrl.pathname || "/";
  const hostname = baseUrl.hostname.toLocaleLowerCase();
  return {
    allowedHosts: [hostname],
    allowedPathPrefixes: [basePath],
    allowedMethods: ["POST"],
    timeoutMs: AI_HTTP_TIMEOUT_MS,
    maxResponseBytes: AI_MAX_RESPONSE_BYTES,
    // 本机推理网关（Magpie / Ollama / LM Studio 等）走 http + 非 443 端口，只在回环地址上放开。
    allowLoopbackHttp: isLoopbackHostname(hostname)
  };
}

export function assertAiBaseUrlAllowed(rawBaseUrl: string) {
  const normalized = rawBaseUrl.replace(/\/+$/, "");
  assertProviderBaseUrlAllowed(normalized, aiNetworkPolicy(normalized));
  return normalized;
}

export function createAiHttpClient(rawBaseUrl: string) {
  const normalized = assertAiBaseUrlAllowed(rawBaseUrl);
  return createProviderHttpClient(aiNetworkPolicy(normalized));
}

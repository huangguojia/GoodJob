import http from "node:http";
import https from "node:https";
import type { RunnerClaim, RunnerIdentity, TaskEventInput } from "./types.js";

interface ClientOptions {
  serverUrl: string;
  token?: string;
}

export interface LocalJsonResponse<T> {
  ok: boolean;
  status: number;
  text: string;
  data: T | null;
}

/**
 * 本机 HTTP(S) JSON 请求。
 * 不用全局 fetch：Node 26 内置 undici 8.x 带浏览器式 badPorts 名单（含 4190），
 * 会在请求发出前直接报 "fetch failed: bad port"。node:http/https 不受该名单限制。
 */
export async function requestLocalJson<T>(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {}
): Promise<LocalJsonResponse<T>> {
  const url = new URL(rawUrl);
  const transport = url.protocol === "https:" ? https : http;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return await new Promise<LocalJsonResponse<T>>((resolve, reject) => {
    const request = transport.request(
      url,
      { method: options.method ?? "GET", headers: options.headers ?? {} },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data: T | null = null;
          try {
            data = text ? (JSON.parse(text) as T) : null;
          } catch {
            data = null;
          }
          const status = response.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status, text, data });
        });
        response.on("error", reject);
      }
    );
    const timer = setTimeout(() => {
      request.destroy(new Error("请求超时"));
    }, timeoutMs);
    timer.unref();
    if (options.signal) {
      if (options.signal.aborted) request.destroy(new Error("请求已取消"));
      else options.signal.addEventListener("abort", () => request.destroy(new Error("请求已取消")), { once: true });
    }
    request.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on("close", () => clearTimeout(timer));
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}

export class GoodJobRunnerClient {
  constructor(private readonly options: ClientOptions) {}

  private async request<T>(path: string, input: object, authenticated = true): Promise<T> {
    const response = await requestLocalJson<T & { message?: string }>(
      `${this.options.serverUrl}${path}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(authenticated && this.options.token ? { authorization: `Runner ${this.options.token}` } : {})
        },
        body: JSON.stringify(input),
        timeoutMs: 15_000
      }
    );
    const body = (response.data || { message: `HTTP ${response.status}` }) as T & { message?: string };
    if (!response.ok) throw new Error(body.message || `CRM 请求失败（HTTP ${response.status}）`);
    return body;
  }

  pair(input: RunnerIdentity & { code: string; displayName: string }) {
    return this.request<{ runner: { id: string; displayName: string }; token: string }>("/api/integrations/runner-agent/pair", input, false);
  }

  async claim() {
    const result = await this.request<{ claim: RunnerClaim | null }>("/api/integrations/runner-agent/claim", {});
    return result.claim;
  }

  heartbeat(identity: Partial<RunnerIdentity> & { lastError?: string; taskId?: string; leaseToken?: string }) {
    return this.request<{ ok: boolean; cancelRequested: boolean }>("/api/integrations/runner-agent/heartbeat", identity);
  }

  event(taskId: string, leaseToken: string, event: TaskEventInput) {
    return this.request<{ ok: boolean }>(`/api/integrations/runner-agent/tasks/${encodeURIComponent(taskId)}/events`, {
      leaseToken, ...event
    });
  }

  events(taskId: string, leaseToken: string, events: TaskEventInput[]) {
    return this.request<{ ok: boolean }>(`/api/integrations/runner-agent/tasks/${encodeURIComponent(taskId)}/events/batch`, {
      leaseToken, events
    });
  }

  complete(taskId: string, leaseToken: string, input: {
    status: "succeeded" | "failed" | "cancelled";
    resultText: string;
    errorMessage: string;
    outputTruncated: boolean;
    codexThreadId: string;
  }) {
    return this.request<{ ok: boolean; status: string }>(`/api/integrations/runner-agent/tasks/${encodeURIComponent(taskId)}/complete`, {
      leaseToken, ...input
    });
  }
}

// SPDX-License-Identifier: Apache-2.0
//
// A small Chrome DevTools Protocol client over the `ws` package already in the lockfile. Every method passes the
// exact allow-list first; every reply is outside data and is checked by the caller's schema.

import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { z } from "zod";
import { checkDevToolsSocket, checkMethod } from "../guards";
import { RefusedError } from "../refusal";

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string; code?: number };
  sessionId?: string;
}
const cdpMessage: z.ZodType<CdpMessage> = z.looseObject({
  id: z.number().int().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ message: z.string().optional(), code: z.number().optional() }).optional(),
  sessionId: z.string().optional(),
});

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class CdpError extends Error {
  constructor(readonly method: string, message: string) {
    super(`${method}: ${message}`);
    this.name = "CdpError";
  }
}

export class CdpClient extends EventEmitter {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  private constructor(private readonly socket: WebSocket, private readonly allowed: ReadonlySet<string>, private readonly timeoutMs: number) {
    super();
    socket.on("message", (data) => this.onMessage(data.toString()));
    socket.on("close", () => this.failAll("the DevTools connection closed"));
    socket.on("error", () => this.failAll("the DevTools connection failed"));
  }

  /** Connects to a loopback browser endpoint only. */
  static connect(url: string, allowed: ReadonlySet<string>, timeoutMs = 15_000): Promise<CdpClient> {
    const socket = checkDevToolsSocket(url);
    if (!socket.ok) return Promise.reject(new RefusedError(socket));
    return new Promise((resolve, reject) => {
      // No Origin header, no redirects, no compression, a bounded message size.
      const ws = new WebSocket(socket.url, { followRedirects: false, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024, handshakeTimeout: timeoutMs });
      ws.once("open", () => resolve(new CdpClient(ws, allowed, timeoutMs)));
      ws.once("error", () => reject(new CdpError("connect", "could not open the DevTools socket")));
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = this.timeoutMs): Promise<unknown> {
    const allowed = checkMethod(this.allowed, method);
    if (!allowed.ok) return Promise.reject(new RefusedError(allowed));
    if (this.closed) return Promise.reject(new CdpError(method, "the connection is closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpError(method, "timed out"));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** Sends and checks the reply against a schema. */
  async call<T>(schema: z.ZodType<T>, method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number): Promise<T> {
    const reply = schema.safeParse(await this.send(method, params, sessionId, timeoutMs));
    if (!reply.success) throw new CdpError(method, "the browser's reply had an unexpected shape");
    return reply.data;
  }

  close(): void {
    this.closed = true;
    this.socket.close();
    this.failAll("the DevTools connection closed");
  }

  private onMessage(text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const parsed = cdpMessage.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (typeof message.id === "number") {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.reject(new CdpError(waiting.method, message.error.message ?? "the browser refused the call"));
      else waiting.resolve(message.result ?? {});
      return;
    }
    if (message.method) {
      const event: CdpEvent = { method: message.method, params: message.params ?? {}, ...(message.sessionId ? { sessionId: message.sessionId } : {}) };
      this.emit("event", event);
    }
  }

  private failAll(reason: string): void {
    this.closed = true;
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new CdpError(waiting.method, reason));
      this.pending.delete(id);
    }
    this.emit("closed");
  }
}

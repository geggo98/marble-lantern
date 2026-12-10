// TURN provider: Cloudflare's `generate-ice-servers` API (ADR 0005, "Switching the backend").
// The API token and the key ID never leave this module except in the request to the provider.
import type { IceServer } from "./protocol";

export interface TurnEnv {
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  /** The issue request has the body {"ttl":600}; the revoke request has none. */
  body?: string;
  /** "manual": a redirect answer is a failure; the Worker never follows it to another host. */
  redirect: "manual";
  signal: AbortSignal;
}

/** The part of `fetch` this module uses; injectable for tests. */
export type FetchLike = (url: string, init: FetchInit) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export const TURN_API_ORIGIN = "https://rtc.live.cloudflare.com";

/** Upper bound for the provider's answer, in characters. A real answer has about 1 KB. */
const MAX_ANSWER_CHARS = 65_536;

function cleanIceServer(v: unknown): IceServer | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const urls = o.urls;
  const urlsOk = typeof urls === "string" || (Array.isArray(urls) && urls.length > 0 && urls.every((u) => typeof u === "string"));
  if (!urlsOk) return null;
  const out: IceServer = { urls: urls as string | string[] };
  if (o.username !== undefined) {
    if (typeof o.username !== "string") return null;
    out.username = o.username;
  }
  if (o.credential !== undefined) {
    if (typeof o.credential !== "string") return null;
    out.credential = o.credential;
  }
  return out;
}

/**
 * Asks the provider for ICE servers with a credential lifetime of `ttl` seconds. Returns null on
 * every failure (missing secret, network error, non-2xx status, timeout, unexpected answer). The
 * caller never sees the provider's text, so it cannot forward it.
 */
export async function requestIceServers(env: TurnEnv, ttl: number, timeoutMs: number, doFetch: FetchLike): Promise<IceServer[] | null> {
  const keyId = env.TURN_KEY_ID;
  const token = env.TURN_KEY_API_TOKEN;
  if (!keyId || !token) return null;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const call = (async (): Promise<IceServer[] | null> => {
    try {
      const res = await doFetch(`${TURN_API_ORIGIN}/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl }),
        redirect: "manual",
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.length > MAX_ANSWER_CHARS) return null;
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null) return null;
      const list = (parsed as Record<string, unknown>).iceServers;
      if (!Array.isArray(list) || list.length === 0) return null;
      const servers = list.map(cleanIceServer);
      return servers.every((s): s is IceServer => s !== null) ? servers : null;
    } catch {
      return null;
    }
  })();
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Asks the provider to revoke the credential with this user name (spec, "TURN credentials", Revoke). True when the provider
 * answered with a 2xx status. Never throws and never retries; the answer changes nothing else. The request carries the key ID,
 * the API token and the user name of the provider's own earlier answer, and nothing of a client.
 */
export async function revokeCredential(env: TurnEnv, username: string, timeoutMs: number, doFetch: FetchLike): Promise<boolean> {
  const keyId = env.TURN_KEY_ID;
  const token = env.TURN_KEY_API_TOKEN;
  if (!keyId || !token) return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, timeoutMs);
  });
  const call = (async (): Promise<boolean> => {
    try {
      const res = await doFetch(`${TURN_API_ORIGIN}/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/${encodeURIComponent(username)}/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "manual",
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    }
  })();
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

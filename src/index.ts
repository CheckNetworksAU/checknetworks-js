// The official JavaScript and TypeScript client for the Check Networks API.
//
//   const cn = createCheckNetworksClient({ clientId, clientSecret, scope: ["account:read"] });
//   const { data } = await cn.GET("/ping");
//
// Hand-written. The types in ./generated/schema.ts are generated from the
// OpenAPI document by openapi-typescript; openapi-fetch makes the calls.

import createClient, { type Client } from "openapi-fetch";
import type { paths } from "./generated/schema.js";

export type { paths, components, operations } from "./generated/schema.js";

export const PRODUCTION_BASE_URL = "https://api.checknetworks.tools/v2";
export const SANDBOX_BASE_URL = "https://api.checknetworks.dev/v2";

/** The writes that take an Idempotency-Key. */
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The statuses worth waiting out: 429 (a rate limit), 503 (busy) and 409
 * `idempotency_in_progress`. A 409 for anything else carries no Retry-After,
 * and is returned as it is.
 */
const RETRY_STATUSES = new Set([409, 429, 503]);

export interface CheckNetworksOptions {
  clientId: string;
  clientSecret: string;
  /** The scopes the token needs; it carries no others. */
  scope?: string | string[];
  /** Defaults from the secret: `cn_test_` is the sandbox, `cn_live_` production. */
  baseUrl?: string;
  /** How many times one call waits out a Retry-After (default 2). */
  maxRetries?: number;
  /** The longest Retry-After, in seconds, worth waiting (default 60). */
  maxRetryWait?: number;
  /** Seconds before expiry at which a new token is fetched (default 60). */
  refreshMargin?: number;
  /** The fetch to call through; the global one by default. */
  fetch?: typeof fetch;
}

/** POST /oauth/token refused the credentials; `body` says why. */
export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Check Networks refused the token request (${status}): ${body}`);
    this.name = "AuthError";
  }
}

/**
 * Holds the current access token, and fetches a new one when it is due. A
 * token lasts an hour; asking for one per call would run into POST
 * /oauth/token's own limit of 30 a minute.
 */
export class TokenProvider {
  #token: string | null = null;
  #expiresAt = 0;
  #pending: Promise<string> | null = null;
  /** The scopes the current token carries. Check it first when a call answers 403. */
  scopes: string[] = [];

  constructor(
    private readonly tokenUrl: string,
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly scope = "",
    private readonly refreshMargin = 60,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  /** The current token, fetching a new one when it is missing or about to expire. */
  async token(): Promise<string> {
    if (this.#token !== null && Date.now() < this.#expiresAt - this.refreshMargin * 1000) {
      return this.#token;
    }
    // One fetch however many calls are waiting on it.
    this.#pending ??= this.#fetch().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  /** Drops the token, so the next call fetches a new one (after a 401). */
  invalidate(): void {
    this.#token = null;
    this.#expiresAt = 0;
  }

  async #fetch(): Promise<string> {
    const body: Record<string, string> = {
      grant_type: "client_credentials",
      client_id: this.clientId,
      client_secret: this.clientSecret,
    };
    if (this.scope !== "") body.scope = this.scope;

    const response = await this.fetchImpl(this.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    let data: { access_token?: unknown; expires_in?: unknown; scope?: unknown } | null = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (response.status !== 200 || typeof data?.access_token !== "string") {
      throw new AuthError(response.status, raw);
    }
    this.#token = data.access_token;
    this.#expiresAt = Date.now() + (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000;
    this.scopes = typeof data.scope === "string" ? data.scope.split(" ").filter((s) => s !== "") : [];
    return this.#token;
  }
}

/** `Retry-After` in seconds, as a number or an HTTP date; null when absent or unreadable. */
export function retryAfterSeconds(response: Response): number | null {
  const value = response.headers.get("Retry-After")?.trim() ?? "";
  if (value === "") return null;
  if (/^\d+$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, (at - Date.now()) / 1000);
}

function baseUrlFor(clientSecret: string): string {
  if (clientSecret.startsWith("cn_test_")) return SANDBOX_BASE_URL;
  if (clientSecret.startsWith("cn_live_")) return PRODUCTION_BASE_URL;
  throw new Error("Pass baseUrl: the secret starts with neither cn_test_ (sandbox) nor cn_live_ (production).");
}

/**
 * A fetch that, for each request: adds an `Idempotency-Key` to a write that
 * has none, so every retry reuses it; sends the current token; fetches a new
 * token once on a 401; and waits out a 429, 503 or 409 with a `Retry-After`,
 * up to `maxRetries` times, unless it asks for more than `maxRetryWait`
 * seconds, when the response comes back to you instead.
 */
export function createCheckNetworksFetch(
  tokens: TokenProvider,
  options: Pick<CheckNetworksOptions, "maxRetries" | "maxRetryWait" | "fetch"> = {},
): typeof fetch {
  const maxRetries = options.maxRetries ?? 2;
  const maxRetryWait = options.maxRetryWait ?? 60;
  const inner = options.fetch ?? globalThis.fetch;

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const base = new Request(input, init);
    if (WRITES.has(base.method.toUpperCase()) && !base.headers.has("Idempotency-Key")) {
      base.headers.set("Idempotency-Key", crypto.randomUUID());
    }

    let refreshed = false;
    for (let attempt = 0; ; ) {
      const request = base.clone();
      request.headers.set("Authorization", `Bearer ${await tokens.token()}`);
      const response = await inner(request);

      if (response.status === 401 && !refreshed) {
        refreshed = true;
        await response.body?.cancel();
        tokens.invalidate();
        continue;
      }
      const wait = RETRY_STATUSES.has(response.status) && attempt < maxRetries ? retryAfterSeconds(response) : null;
      if (wait === null || wait > maxRetryWait) return response;

      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      attempt++;
    }
  };
}

export type CheckNetworksClient = Client<paths> & { tokens: TokenProvider };

/** An openapi-fetch client, typed from the spec, whose every call goes through createCheckNetworksFetch. */
export function createCheckNetworksClient(options: CheckNetworksOptions): CheckNetworksClient {
  const baseUrl = (options.baseUrl ?? baseUrlFor(options.clientSecret)).replace(/\/+$/, "");
  const scope = Array.isArray(options.scope) ? options.scope.join(" ") : (options.scope ?? "");
  const tokens = new TokenProvider(
    `${baseUrl}/oauth/token`,
    options.clientId,
    options.clientSecret,
    scope,
    options.refreshMargin ?? 60,
    options.fetch ?? globalThis.fetch,
  );
  const client = createClient<paths>({ baseUrl, fetch: createCheckNetworksFetch(tokens, options) });
  return Object.assign(client, { tokens });
}

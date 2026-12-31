// Runs in the release build (#4916), on the built dist/, against a stand-in
// for the API on a local port: nothing here reaches Check Networks.
// `npm test` (node --test); no test framework to install.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import { AuthError, PRODUCTION_BASE_URL, SANDBOX_BASE_URL, createCheckNetworksClient } from "../dist/index.js";

const seen = { tokens: 0, writes: new Map() };
let server;
let baseUrl;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw === "" ? {} : JSON.parse(raw);
}

before(async () => {
  server = createServer(async (req, res) => {
    const body = await readJson(req);
    if (req.method === "POST" && req.url === "/v2/oauth/token") {
      if (body.grant_type !== "client_credentials" || body.client_id !== "test-client" || body.client_secret !== "cn_test_secret") {
        return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
      }
      seen.tokens++;
      return send(res, 200, { token_type: "Bearer", expires_in: 3600, access_token: `tok-${seen.tokens}`, scope: body.scope ?? "" });
    }
    if (!(req.headers.authorization ?? "").startsWith("Bearer tok-")) {
      return send(res, 401, { code: "unauthenticated", reason: "No valid access token.", messageId: "m-1" });
    }
    if (req.method === "GET" && req.url === "/v2/ping") {
      return send(res, 200, {
        result: {
          keyId: "key-1",
          name: "Test key",
          scopes: ["account:read"],
          accountId: "acc-1",
          ip: "127.0.0.1",
          ipAllowlistActive: false,
          environment: "sandbox",
          tokenExpiresAt: "2030-01-01T00:00:00Z",
          build: { version: "0.9.60", committedAt: "2026-12-28T03:00:20Z" },
        },
      });
    }
    if (req.method === "POST" && req.url === "/v2/test/write") {
      const key = req.headers["idempotency-key"] ?? "";
      const count = seen.writes.get(key) ?? 0;
      seen.writes.set(key, count + 1);
      if (key !== "" && count === 0) {
        return send(res, 429, { code: "rate_limited", reason: "Too many requests.", messageId: "m-2" }, { "Retry-After": "0" });
      }
      return send(res, 201, { result: { idempotencyKey: key, attempts: count + 1 } });
    }
    return send(res, 404, { code: "not_found", reason: "No such path.", messageId: "m-3" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/v2`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const client = (clientSecret = "cn_test_secret") =>
  createCheckNetworksClient({ clientId: "test-client", clientSecret, scope: ["account:read"], baseUrl });

test("fetches a token and calls GET /ping with it", async () => {
  const before = seen.tokens;
  const cn = client();

  const { data, response } = await cn.GET("/ping");

  assert.equal(response.status, 200);
  assert.equal(data.result.accountId, "acc-1");
  assert.equal(data.result.environment, "sandbox");
  assert.deepEqual(cn.tokens.scopes, ["account:read"]);
  assert.equal(seen.tokens, before + 1);
});

test("keeps one token across calls until it is due", async () => {
  const cn = client();
  await Promise.all([cn.GET("/ping"), cn.GET("/ping")]);
  const tokens = seen.tokens;

  await cn.GET("/ping");

  assert.equal(seen.tokens, tokens);
});

test("keys a write and retries it after Retry-After with the same key", async () => {
  const { data, response } = await client().request("post", "/test/write", { body: { x: 1 } });
  const { result } = data;

  assert.equal(response.status, 201);
  assert.equal(result.attempts, 2);
  assert.match(result.idempotencyKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("says why a token was refused", async () => {
  await assert.rejects(client("cn_test_wrong").tokens.token(), (error) => error instanceof AuthError && /invalid_client/.test(error.message));
});

test("picks the sandbox from a cn_test_ secret", async () => {
  const urls = [];
  const fakeFetch = async (input) => {
    urls.push(input instanceof Request ? input.url : String(input));
    return new Response("{}", { status: 401 });
  };
  for (const clientSecret of ["cn_test_x", "cn_live_x"]) {
    await createCheckNetworksClient({ clientId: "id", clientSecret, fetch: fakeFetch }).tokens.token().catch(() => {});
  }
  assert.deepEqual(urls, [`${SANDBOX_BASE_URL}/oauth/token`, `${PRODUCTION_BASE_URL}/oauth/token`]);
});

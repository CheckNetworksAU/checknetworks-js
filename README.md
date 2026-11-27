# Check Networks API for JavaScript and TypeScript

The official JavaScript and TypeScript client for the
[Check Networks API](https://api.checknetworks.tools/docs). Its types are
generated from the API's OpenAPI document, so every path, parameter and field
is typed, and it adds what every integration needs:

- **Signing in.** It gets an access token with your API key's Client ID and
  Client Secret, keeps it, and gets a new one shortly before it expires (a
  token lasts an hour). A `401` makes it get a new token and try once more.
- **Safe retries.** Every write (`POST`, `PUT`, `PATCH`, `DELETE`) carries an
  `Idempotency-Key`, so a retry never does the work twice. Send your own key
  to keep one across your own retries.
- **Waiting when asked.** A `429`, `503` or `409` with a `Retry-After` header
  is waited out and sent again, up to twice by default.

The client's version is the API document's version.

## Install

```
npm install @checknetworks/sdk
```

Node 18 or later. It calls the API with `fetch`. Keep your Client Secret on a
server: never ship it to a browser.

## Get a key

Build against the **sandbox** first: a separate copy of the platform where
nothing reaches a carrier. Its base URL is `https://api.checknetworks.dev/v2`.
Ask your Account Manager for one, then create an API key in the sandbox portal
under **Company Settings → Integrations → API Keys**. A sandbox secret starts
`cn_test_`. See [The API sandbox](https://api.checknetworks.tools/docs/start/sandbox/).

## Token, ping and a first read

```ts
import { SANDBOX_BASE_URL, createCheckNetworksClient } from "@checknetworks/sdk";

const cn = createCheckNetworksClient({
  clientId: process.env.CN_CLIENT_ID!,
  clientSecret: process.env.CN_CLIENT_SECRET!, // cn_test_…: the sandbox
  scope: ["account:read"],
  baseUrl: SANDBOX_BASE_URL, // https://api.checknetworks.dev/v2
});

// The token: fetched on the first call, or now if you ask for it.
await cn.tokens.token();
console.log(cn.tokens.scopes); // what the token really carries

// GET /ping: which key, account and environment answered.
const ping = await cn.GET("/ping");
console.log(ping.data?.result.accountId, ping.data?.result.environment); // … sandbox

// GET /account: your account's details.
const { data, error } = await cn.GET("/account");
if (error) throw new Error(`${error.error.code}: ${error.error.reason}`);
console.log(data.result?.clientNumber, data.result?.status);
```

Leave out `baseUrl` and the client picks it from the secret: `cn_test_` is the
sandbox and `cn_live_` production. In production every call runs against your
real account, and a carrier write places a real order.

`cn` is an [openapi-fetch](https://openapi-ts.dev/openapi-fetch/) client:
`cn.GET`, `cn.POST`, `cn.PATCH` and the rest take a path from the reference and
its `params` and `body`, all typed, and return `{ data, error, response }`. The
types are exported as `paths`, `components` and `operations`. A refused token
request throws `AuthError`.

## Options

`createCheckNetworksClient({ clientId, clientSecret, scope, baseUrl,
maxRetries = 2, maxRetryWait = 60, refreshMargin = 60, fetch })`. A
`Retry-After` longer than `maxRetryWait` seconds is not waited: the response
comes back to you. `createCheckNetworksFetch` gives the same signing in and
retries as a plain `fetch`, for a client of your own.

## More

- [API reference](https://api.checknetworks.tools/docs/reference/): every endpoint, its scope and fields
- [Getting started, errors and limits](https://api.checknetworks.tools/docs/start/overview/)
- Support: support@checknetworks.com.au. Quote the `CN-Message-Id` header of the call.

## Licence

This library is MIT licensed: see [LICENSE](LICENSE). The Check Networks API
it calls is used under your agreement with Check Networks and the
[API Terms](https://help.checknetworks.tools/api/terms/).

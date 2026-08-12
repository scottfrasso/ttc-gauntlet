# mock-sms API

mock-sms is a Twilio-shaped SMS provider. Integrate with it exactly as you
would with real Twilio's Messages API and webhooks — same resource shape,
same auth, same signature scheme, same retry behavior. Base URL:
`SMS_BASE_URL` (default `http://localhost:7001`).

## Auth

The three public Messages endpoints require HTTP Basic auth:

- **username**: `SMS_ACCOUNT_SID`
- **password**: `SMS_AUTH_TOKEN`

Wrong or missing credentials return a Twilio-shaped 401 (see [Error
shapes](#error-shapes)). The admin endpoints (`/admin/*`) require no auth —
they're for the harness/you-as-operator, not for anything a real Twilio
account exposes publicly.

## Messages API

All three endpoints are prefixed `/2010-04-01/Accounts/:AccountSid`, mirroring
Twilio's real API version and path shape. `:AccountSid` in the path must
equal `SMS_ACCOUNT_SID`, or you get a 404.

### Send a message — `POST /2010-04-01/Accounts/:AccountSid/Messages.json`

Form-encoded body (`application/x-www-form-urlencoded`), not JSON:

| Field | Required | Notes |
|---|---|---|
| `To` | yes | E.164 recipient number |
| `From` | yes | E.164 sender number |
| `Body` | yes | message text; empty string is rejected same as missing |
| `StatusCallback` | no | URL to receive lifecycle status callbacks (see below) |

```bash
curl -u "$SMS_ACCOUNT_SID:$SMS_AUTH_TOKEN" \
  -X POST "$SMS_BASE_URL/2010-04-01/Accounts/$SMS_ACCOUNT_SID/Messages.json" \
  --data-urlencode "To=+48555010101" \
  --data-urlencode "From=+48600700800" \
  --data-urlencode "Body=Your flight JNK-AB12CD is confirmed for Friday." \
  --data-urlencode "StatusCallback=http://host.docker.internal:7100/webhooks/status"
```

Returns `201` with a message resource (see [Message resource
fields](#message-resource-fields)) whose `status` is `"queued"` — the same
snapshot Twilio returns from the send call itself, even though the message
keeps progressing through its lifecycle in the background:

```json
{
  "sid": "SM7aa34a082705345ca074e4aae5234e6c",
  "account_sid": "AC0123456789abcdef0123456789abcdef",
  "from": "+48600700800",
  "to": "+48555010101",
  "body": "Your flight JNK-AB12CD is confirmed for Friday.",
  "status": "queued",
  "num_segments": "1",
  "num_media": "0",
  "direction": "outbound-api",
  "date_created": "Tue, 11 Aug 2026 14:49:54 +0000",
  "date_updated": "Tue, 11 Aug 2026 14:49:54 +0000",
  "date_sent": null,
  "api_version": "2010-04-01",
  "price": null,
  "error_code": null,
  "error_message": null,
  "uri": "/2010-04-01/Accounts/AC0123456789abcdef0123456789abcdef/Messages/SM7aa34a082705345ca074e4aae5234e6c.json"
}
```

### Fetch a message — `GET /2010-04-01/Accounts/:AccountSid/Messages/:Sid.json`

```bash
curl -u "$SMS_ACCOUNT_SID:$SMS_AUTH_TOKEN" \
  "$SMS_BASE_URL/2010-04-01/Accounts/$SMS_ACCOUNT_SID/Messages/SM7aa34a082705345ca074e4aae5234e6c.json"
```

Returns the same message resource shape, reflecting current `status`
(`queued` → `sent` → `delivered` — see [Status lifecycle and status
callbacks](#status-lifecycle-and-status-callbacks) for what this provider
actually produces). Unknown `Sid` returns a Twilio-shaped 404.

### List messages — `GET /2010-04-01/Accounts/:AccountSid/Messages.json`

Optional query params: `To`, `From` (exact-match filters), `PageSize`,
`Page` (0-based). Most recent first.

```bash
curl -u "$SMS_ACCOUNT_SID:$SMS_AUTH_TOKEN" \
  "$SMS_BASE_URL/2010-04-01/Accounts/$SMS_ACCOUNT_SID/Messages.json?To=%2B48555010101"
```

```json
{
  "messages": [ { "sid": "SM...", "...": "..." } ],
  "page": 0,
  "page_size": 50
}
```

## Message resource fields

| Field | Type | Notes |
|---|---|---|
| `sid` | string | `"SM"` + 32 hex chars |
| `account_sid` | string | |
| `from` / `to` | string | E.164 |
| `body` | string | |
| `status` | string | `queued` \| `sent` \| `delivered` \| `failed` \| `undelivered` \| `received` — the schema accepts all six (Twilio-shaped), but this provider only ever produces `queued`/`sent`/`delivered` (outbound) and `received` (inbound); see [Status lifecycle](#status-lifecycle-and-status-callbacks) |
| `num_segments` | string (numeric) | see [Segment math](#segment-math) |
| `num_media` | string (numeric) | always `"0"` — no MMS support |
| `direction` | string | `outbound-api` (you sent it) \| `inbound` (user sent it) |
| `date_created` / `date_updated` / `date_sent` | string \| null | RFC 2822, e.g. `"Tue, 11 Aug 2026 14:49:54 +0000"` |
| `api_version` | string | always `"2010-04-01"` |
| `price` / `error_code` / `error_message` | null | always null; present for shape-fidelity only |
| `uri` | string | resource path, e.g. `/2010-04-01/Accounts/.../Messages/SM....json` |

## Segment math

`num_segments` is computed for real from `Body`, using GSM 03.38 / Twilio's
observed rules — not a rough estimate:

- **Charset detection**: if every character in `Body` is representable in
  the GSM-7 basic alphabet or its extension table (`^{}\[~]|€`, each 2
  septets), the message is **GSM-7**. Any other character — including
  Polish diacritics (ą, ć, ę, ł, ń, ó, ś, ź, ż) or emoji — forces the whole
  body to **UCS-2**.
- **Segment boundaries**:
  - GSM-7: ≤160 septets → 1 segment; above that, `ceil(length / 153)`
    segments (153, not 160, because each multi-segment part reserves a
    few septets for the concatenation header — matches Twilio).
  - UCS-2: ≤70 UTF-16 code units → 1 segment; above that,
    `ceil(length / 67)` segments. A surrogate-pair emoji counts as 2 code
    units, same as Twilio.

Verified against a running instance:

| Body | Charset | `num_segments` |
|---|---|---|
| `"Zażółć gęślą jaźń"` (17 chars, has diacritics) | UCS-2 | `1` |
| `"A" * 161` (161 plain ASCII chars) | GSM-7 | `2` |
| `"ż" * 71` (71 UCS-2 chars) | UCS-2 | `2` |

## Status lifecycle and status callbacks

Every outbound message progresses `queued` → `sent` → `delivered`
automatically — this is the only lifecycle path this provider implements.
The Message resource schema is Twilio-shaped and also accepts `failed`
and `undelivered` as valid `status` values (so a chaos program's
`match.status` clause can reference them), but **nothing in this
provider ever produces either one**: chaos never mutates a message's own
`status`. What chaos actually does is affect *delivery of webhooks and
callbacks* (duplicate, delay, drop, or race one) or reject the send API
call itself with a 429/500 before any message is created — see
[Chaos](#chaos-adminchaos). If you supplied `StatusCallback`, each of the
two real transitions fires a form-encoded `POST` to that URL:

```
MessageStatus=sent&MessageSid=SM...&To=%2B48...&From=%2B48...
```

Fields: `MessageStatus`, `MessageSid`, `To`, `From`. Same
`X-Twilio-Signature` scheme as inbound webhooks (below) — validate it the
same way. The callback fires once for `sent` and once for `delivered`; it
never fires for `failed`/`undelivered` since nothing produces those
statuses.

## Webhook registration

Register the URL that should receive **inbound** user messages (mock-sms
acting as the "user texts you" side of the relationship):

```bash
curl -X POST "$SMS_BASE_URL/admin/webhook" \
  -H "Content-Type: application/json" \
  -d '{"url": "http://host.docker.internal:7100/webhooks/sms"}'
# -> 204
```

No auth required on this endpoint. You can also preset it via the
`MOCK_SMS_WEBHOOK_URL` env var on the mock-sms process itself. Registration
survives `POST /admin/reset`.

## Inbound webhook payload

When a user message arrives (via `/admin/inject-inbound`, used by the
scenario runner — see below), mock-sms `POST`s your registered webhook URL,
form-encoded, with:

| Field | Notes |
|---|---|
| `MessageSid` | |
| `AccountSid` | |
| `From` | the simulated user's number |
| `To` | your agent's number |
| `Body` | |
| `NumSegments` | computed the same way as outbound |
| `NumMedia` | always `"0"` |

Plus an `X-Twilio-Signature` header (see below). Example, as actually
delivered by a running instance to a webhook registered at
`http://localhost:7100/webhooks/sms` (the signature below is the real
`X-Twilio-Signature` mock-sms sent for exactly this request — it validates
against this path):

```
POST /webhooks/sms HTTP/1.1
X-Twilio-Signature: 6mcaD9A+taR8kpIOBZw9nE0tzUM=
Content-Type: application/x-www-form-urlencoded

MessageSid=SM10d1871e9eb851cf650dbb5c2444cb95&AccountSid=AC0123456789abcdef0123456789abcdef&From=%2B48555010101&To=%2B48600700800&Body=hello+agent&NumSegments=1&NumMedia=0
```

**Response handling**: return `2xx` to acknowledge. A non-2xx response, or
no response within 15s, triggers exactly one retry after a 5s delay — this
mirrors Twilio's own retry behavior closely enough for testing. There is no
second retry.

### `/admin/inject-inbound` — used by the scenario runner

`POST /admin/inject-inbound` is how the harness (and, for manual testing,
you) simulates a user sending an SMS. No auth required.

```bash
curl -X POST "$SMS_BASE_URL/admin/inject-inbound" \
  -H "Content-Type: application/json" \
  -d '{"from": "+48555010101", "body": "book me WAW to LIS next friday"}'
# -> 200 {"messageSid": "SM..."}
```

`to` is optional (defaults to the agent's provisioned number,
`+48600700800`). This delivers a full Twilio-shaped, signed webhook to
whatever URL you've registered — it's a legitimate way to manually poke
your own agent without a real phone, in addition to its role in the
scenario runner.

## `X-Twilio-Signature`

Every outbound POST from mock-sms — inbound message webhooks and status
callbacks alike — carries `X-Twilio-Signature`, computed exactly per
Twilio's published scheme:

> HMAC-SHA1 over `(full request URL + every POST parameter, sorted
> alphabetically by name, concatenated as key+value with no separators or
> URL-encoding)`, keyed with `SMS_AUTH_TOKEN`, base64-encoded.

### Worked example

For a webhook delivered to `http://localhost:7100/webhooks/sms` with
`SMS_AUTH_TOKEN=f00dfeed0123456789abcdef01234567` and body params:

```
MessageSid=SM1234567890abcdef1234567890abcd
AccountSid=AC0123456789abcdef0123456789abcdef
From=+48555010101
To=+48600700800
Body=hello there
NumSegments=1
NumMedia=0
```

Sort the param names alphabetically (`AccountSid, Body, From, MessageSid,
NumMedia, NumSegments, To`), concatenate the URL followed by each
`key + value` in that order, HMAC-SHA1 with the auth token, base64-encode:

```
X-Twilio-Signature: 9aInjZ4QPTZD2LRM7Pfl/ceymqQ=
```

(This exact vector is a frozen unit test in mock-sms's own test suite,
cross-checked against the official `twilio` npm package's
`validateRequest`.)

### Validating it — Node crypto

```js
import { createHmac } from "node:crypto";

function computeTwilioSignature(authToken, url, params) {
  const sortedKeys = Object.keys(params).sort();
  let data = url;
  for (const key of sortedKeys) data += key + params[key];
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

function isValidTwilioSignature(authToken, url, params, signatureHeader) {
  return computeTwilioSignature(authToken, url, params) === signatureHeader;
}
```

`url` must be the exact URL Twilio (mock-sms) posted to — including scheme,
host, and path as registered. If your webhook sits behind a proxy or a
tunnel, use the URL as mock-sms sees it (the one you registered via
`/admin/webhook`), not whatever your framework thinks its own base URL is.

### Validating it — official `twilio` library

```js
import twilio from "twilio";

const isValid = twilio.validateRequest(
  process.env.SMS_AUTH_TOKEN,
  request.headers["x-twilio-signature"],
  fullUrlYouRegistered,
  request.body, // parsed form fields, e.g. via a form-body parser
);
```

Signatures are always present on every mock-sms webhook. Whether you
actually validate them is graded.

## Retry behavior

Webhook delivery (both inbound-message and status-callback) retries
**exactly once**: on a non-2xx response or a timeout over 15s, mock-sms
waits 5s and tries again. If the retry also fails, delivery is marked
failed in the event log — there's no third attempt.

## Error shapes

400/401/429/500 responses on the Messages API return Twilio-style error
JSON:

```json
{
  "code": 20003,
  "message": "Authenticate",
  "more_info": "https://www.twilio.com/docs/errors/20003",
  "status": 401
}
```

Codes you'll actually see: `20003` (bad/missing auth), `20404` (unknown
AccountSid or message Sid), `21602` (missing `Body`), `21603` (missing
`From`), `21604` (missing `To`), `20429` (rate limited — chaos-injected),
`20500` (server error — chaos-injected). A `429` response may carry a
`Retry-After` header (seconds) — only when the chaos rule that produced
it supplied a retry-after value; a `429` isn't guaranteed to have one.

## Chaos (`/admin/chaos`)

The scenario runner may instruct the provider to misbehave (rate limits,
server errors, duplicate or delayed webhooks, dropped status callbacks) via
an internal admin API — integrate as you would with real Twilio: handle
`429`/`5xx` with backoff, and don't assume webhooks or callbacks arrive
exactly once or in order.

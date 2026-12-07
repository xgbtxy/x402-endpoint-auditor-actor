# x402 v2 & MCP Endpoint Compliance Auditor (`x402-endpoint-auditor`)

> **Audit any public API or AI-agent server for x402 v2 HTTP 402 payment compliance, CAIP-2 USDC settlement headers, OpenAPI discovery, and Streamable HTTP MCP readiness — returning a 0–100 score, A–F grade, and concrete remediation steps in seconds.**

Built as a lean **128–512 MB browserless Pay-Per-Event (PPE)** Apify Actor for **x402 builders, API marketplaces, CI/CD release gates, Apify MCP (`mcp.apify.com`), and x402 autonomous agent workflows**. **No payment is ever sent**, and SSRF-blocked or unreachable targets are never billed `endpoint-audited`.

---

## What It Audits

- **Discovery Endpoints**: Concurrently probes `/.well-known/x402`, `/openapi.json`, `/llms.txt`, and `/favicon.ico` for directory and agent discoverability.
- **OpenAPI 3.x Hygiene**: Validates `info.contact.email`, verifies free operations explicitly declare `"security": []`, and automatically discovers paid operations annotated with `x-payment-info`.
- **Unpaid x402 v2 Challenge Verification** *(optional, zero spend)*:
  - Confirms unpaid calls return **HTTP `402 Payment Required`**.
  - Decodes and validates the Base64 **`PAYMENT-REQUIRED`** response header (and JSON body fallback).
  - Checks **`x402Version: 2`** (flags legacy v1 as `warn`), **CAIP-2 `network`** (`eip155:8453`, `eip155:84532`, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), **official Circle USDC contract/mint**, and valid EVM (`0x...`) or Solana (Base58) **`payTo`** addresses.
- **Streamable HTTP MCP Readiness** *(optional)*: Runs JSON-RPC `initialize` and `tools/list` against `/mcp` (or the manifest's `mcpEndpoint`), supporting both `application/json` and `text/event-stream` (SSE) responses and session headers.
- **Strict SSRF & DNS-Rebinding Protection**: Blocks `localhost`, loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges, cloud metadata (`169.254.169.254`), IPv6 ULA/mapped-IPv4, DNS rebinding, and redirects to internal hosts before sending any traffic.

---

## Pay-Per-Event (PPE) Pricing

SSRF-blocked and unreachable endpoints are **never billed** `endpoint-audited` or `manifest-checked`.

| Event Name | Event Title | Price (USD) | Billing Trigger |
| :--- | :--- | :---: | :--- |
| `actor-start` | Actor Run Initialized | **`$0.002`** | Charged once per run after input validation |
| `manifest-checked` | Manifest / OpenAPI / MCP Discovered & Parsed | **`$0.005`** | Charged once per audited endpoint when `/.well-known/x402`, `/openapi.json`, or MCP is parsed |
| `endpoint-audited` | Endpoint Audited | **`$0.020`** | Charged once per reachable endpoint whose audit completes |

### Typical Run Cost Examples

| Workload | Events Triggered | Total Cost (USD) |
| :--- | :--- | :---: |
| Single x402 + MCP endpoint (full audit) | `1 × actor-start` + `1 × manifest-checked` + `1 × endpoint-audited` | **`$0.027`** |
| 10 x402 / MCP endpoints (pre-launch QA batch) | `1 × actor-start` + `10 × manifest-checked` + `10 × endpoint-audited` | **`$0.252`** |
| 50 endpoints (directory / marketplace sweep) | `1 × actor-start` + `50 × manifest-checked` + `50 × endpoint-audited` | **`$1.252`** |
| Unreachable or SSRF-blocked target only | `1 × actor-start` | **`$0.002`** |

---

## Scoring Rubric

Each compliance check carries a weight (`pass = 100%`, `warn = 50%`, `fail = 0%`).

| Grade | Score Range | Interpretation |
| :---: | :---: | :--- |
| **A** | `90–100` | Production-ready for x402 v2 clients, MCP registries, and automated directories |
| **B** | `80–89` | Minor discovery or metadata warnings (e.g., missing `/llms.txt` or `/favicon.ico`) |
| **C** | `70–79` | Legacy x402 v1 conventions or incomplete OpenAPI / MCP metadata |
| **D** | `60–69` | Significant gaps in payment headers or MCP handshake |
| **F** | `< 60` | Non-compliant, unreachable, or SSRF-blocked |

---

## Input Reference & Example

### Complete Input JSON Example

```json
{
  "urls": [
    "https://cf-x402-mcp.yan8925298.workers.dev"
  ],
  "probePaidRoutes": true,
  "checkMcp": true,
  "timeoutMs": 10000
}
```

### Field Reference

| Field | Type | Default | Description |
| :--- | :--- | :---: | :--- |
| `urls` | `string[]` | *(required)* | 1–50 public `http://` or `https://` URLs (origin or specific paid route) |
| `probePaidRoutes` | `boolean` | `true` | Send unpaid requests to target / OpenAPI paid routes and verify HTTP `402` challenge |
| `checkMcp` | `boolean` | `true` | Probe `/mcp` (or manifest `mcpEndpoint`) with JSON-RPC `initialize` + `tools/list` |
| `timeoutMs` | `integer` | `10000` | Per-request HTTP timeout in milliseconds (`1000–60000`) |

---

## Output Structure & Real Examples

Every run produces three outputs linked in `.actor/output_schema.json`:

1. **Default Dataset (`items`)** — One structured JSON audit report per URL.
2. **Key-Value Store `OUTPUT`** — Run totals (`audited`, `blocked`, `unreachable`) and itemized PPE charge ledger.
3. **Key-Value Store `AUDIT_REPORT.md`** — Human-readable Markdown summary with per-check `PASS`/`WARN`/`FAIL` badges and remediation steps.

### Dataset Item Example

```json
{
  "url": "https://good.example.com/api/price",
  "origin": "https://good.example.com",
  "status": "audited",
  "readinessScore": 100,
  "grade": "A",
  "checks": [
    { "id": "discovery.x402-manifest", "title": "/.well-known/x402 manifest", "status": "pass", "weight": 10, "detail": "Found and parsed" },
    { "id": "discovery.openapi", "title": "/openapi.json discovery document", "status": "pass", "weight": 10, "detail": "Found and parsed" },
    { "id": "discovery.llms-txt", "title": "/llms.txt", "status": "pass", "weight": 5, "detail": "Found" },
    { "id": "discovery.favicon", "title": "/favicon.ico", "status": "pass", "weight": 3, "detail": "Found" },
    { "id": "openapi.contact", "title": "OpenAPI info.contact.email", "status": "pass", "weight": 5, "detail": "Present" },
    { "id": "openapi.free-security", "title": "Free routes declare security: []", "status": "pass", "weight": 5, "detail": "1 free route(s)" },
    { "id": "mcp.initialize", "title": "MCP initialize", "status": "pass", "weight": 10, "detail": "https://good.example.com/mcp" },
    { "id": "mcp.tools-list", "title": "MCP tools/list", "status": "pass", "weight": 10, "detail": "1 tool(s)" },
    { "id": "paid.http-402", "title": "Unpaid request returns HTTP 402", "status": "pass", "weight": 15, "detail": "GET /api/price -> 402" },
    { "id": "paid.header", "title": "PAYMENT-REQUIRED header is valid Base64 JSON", "status": "pass", "weight": 8, "detail": "GET /api/price" },
    { "id": "paid.version", "title": "x402Version is 2", "status": "pass", "weight": 10, "detail": "GET /api/price" },
    { "id": "paid.network", "title": "Network uses CAIP-2 identifiers", "status": "pass", "weight": 8, "detail": "GET /api/price: eip155:8453" },
    { "id": "paid.asset", "title": "Asset is official USDC", "status": "pass", "weight": 8, "detail": "GET /api/price" },
    { "id": "paid.payto", "title": "payTo is a valid address", "status": "pass", "weight": 8, "detail": "GET /api/price" }
  ],
  "manifestFound": true,
  "charged": {
    "manifestChecked": true,
    "endpointAudited": true
  },
  "auditedAt": "2026-12-06T12:00:00.000Z"
}
```

### Key-Value Store `OUTPUT` Summary Example

```json
{
  "urlsRequested": 3,
  "audited": 2,
  "blocked": 1,
  "unreachable": 0,
  "charges": [
    { "eventName": "actor-start", "count": 1, "unitPriceUsd": 0.002, "totalUsd": 0.002, "mode": "apify" },
    { "eventName": "manifest-checked", "count": 1, "unitPriceUsd": 0.005, "totalUsd": 0.005, "mode": "apify" },
    { "eventName": "endpoint-audited", "count": 1, "unitPriceUsd": 0.02, "totalUsd": 0.02, "mode": "apify" },
    { "eventName": "manifest-checked", "count": 1, "unitPriceUsd": 0.005, "totalUsd": 0.005, "mode": "apify" },
    { "eventName": "endpoint-audited", "count": 1, "unitPriceUsd": 0.02, "totalUsd": 0.02, "mode": "apify" }
  ],
  "totalChargedUsd": 0.052
}
```

---

## Use with Apify MCP, x402 & SDKs

### 1. Claude Desktop / Cursor (`mcp.apify.com`)

```json
{
  "mcpServers": {
    "apify-x402-auditor": {
      "url": "https://mcp.apify.com/?actors=<APIFY_USERNAME>/x402-endpoint-auditor",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN>"
      }
    }
  }
}
```

### 2. Call via `mcpc` CLI (MCP / x402 Agent Workflows)

```bash
mcpc https://mcp.apify.com tools-call call-actor \
  actor="<APIFY_USERNAME>/x402-endpoint-auditor" \
  input='{"urls":["https://cf-x402-mcp.yan8925298.workers.dev"],"probePaidRoutes":true,"checkMcp":true}'
```

### 3. Call via Apify TypeScript / JavaScript SDK (`apify-client`)

```ts
import { ApifyClient } from 'apify-client';

const client = new ApifyClient({ token: process.env.APIFY_TOKEN });

const run = await client.actor('<APIFY_USERNAME>/x402-endpoint-auditor').call({
  urls: ['https://cf-x402-mcp.yan8925298.workers.dev'],
  probePaidRoutes: true,
  checkMcp: true,
  timeoutMs: 10000,
});

const { items } = await client.dataset(run.defaultDatasetId).listItems();
const report = await client.keyValueStore(run.defaultKeyValueStoreId).getRecord('AUDIT_REPORT.md');
console.log(items[0].grade, items[0].readinessScore, String(report?.value ?? '').slice(0, 200));
```

### 4. Call via Apify REST API (or x402-Enabled HTTP Proxy)

```bash
curl -X POST "https://api.apify.com/v2/acts/<ACTOR_ID>/run-sync-get-dataset-items?token=<APIFY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "urls": ["https://cf-x402-mcp.yan8925298.workers.dev"],
    "probePaidRoutes": true,
    "checkMcp": true,
    "timeoutMs": 10000
  }'
```

Fetch the Markdown compliance report directly from the default Key-Value Store:

```bash
curl "https://api.apify.com/v2/key-value-stores/<STORE_ID>/records/AUDIT_REPORT.md?token=<APIFY_TOKEN>"
```

---

## Apify Console Quick-Publish Reference

Use the exact values below when importing this repository from Git in Apify Console and publishing to Apify Store:

| Apify Console Field | Copy-Paste Value |
| :--- | :--- |
| **GitHub Repository URL** | `https://github.com/xgbtxy/x402-endpoint-auditor-actor` |
| **Actor Name** | `x402-endpoint-auditor` |
| **Title** | `x402 v2 & MCP Endpoint Compliance Auditor` |
| **SEO Description** | `Pay-Per-Event Actor that audits public HTTP endpoints for x402 v2 payment compliance (402 challenge, CAIP-2 network, USDC asset, payTo), OpenAPI discovery and MCP initialize/tools-list. Returns a 0-100 readiness score, A-F grade and remediation steps.` |
| **Categories** | `AI`, `DEVELOPER_TOOLS`, `AUTOMATION` |
| **Pricing Model** | `Pay-Per-Event (PPE)` (`.actor/pay_per_event.json`) |
| **PPE Event 1** | `actor-start` — `$0.002` *(Actor Run Initialized)* |
| **PPE Event 2** | `manifest-checked` — `$0.005` *(Manifest / OpenAPI / MCP Discovered & Parsed)* |
| **PPE Event 3** | `endpoint-audited` — `$0.02` *(Endpoint Audited)* |

---

## Local Development & Verification

```bash
npm install
npx tsc --noEmit
npm run build
npm test
npm run dry-run
```

MIT licensed.

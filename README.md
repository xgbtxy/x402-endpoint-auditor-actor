# x402 v2 & MCP Endpoint Compliance Auditor (`xgbtxy/x402-endpoint-auditor`)

> **Dual-Mode Pay-Per-Event Batch Actor & Native Standby Streamable HTTP MCP Server (`/mcp`) that audits any public API or AI-agent server for x402 v2 HTTP 402 payment compliance, CAIP-2 USDC settlement headers, ERC-8021 builder-code attribution, OpenAPI discovery, and Streamable HTTP MCP readiness — returning a 0–100 score, A–F grade, and concrete remediation steps in seconds.**

Built as a lean **128–512 MB browserless Pay-Per-Event (PPE)** Apify Actor (`xgbtxy/x402-endpoint-auditor`, Actor ID `a2tnNivanay48Y1vr`, `v0.2.0`) for **x402 builders, API marketplaces, CI/CD release gates, Apify MCP (`mcp.apify.com`), Direct Standby MCP (`/mcp`), and autonomous x402 USDC agent workflows (`agi.apify.com`)**. **No payment is ever sent to audited targets**, and SSRF-blocked or unreachable targets are never billed `endpoint-audited` or `manifest-checked`.

---

## Dual-Mode Architecture (`v0.2.0`)

1. **Standard Batch Mode (`Actor.getInput()`)**:
   - Audits 1–50 public origins or paid routes in a single run.
   - Outputs structured Dataset items, a Key-Value Store `OUTPUT` PPE charge ledger, and `AUDIT_REPORT.md`.
2. **Native Apify Standby Streamable HTTP MCP Server (`usesStandbyMode: true`, `webServerMcpPath: "/mcp"`)**:
   - Persistent low-latency JSON-RPC 2.0 MCP server (`2025-06-18` default; negotiates `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`).
   - Exposes `audit_x402_endpoint` (single target) and `batch_audit_x402_endpoints` (1–50 targets) with strict JSON Schemas (`additionalProperties: false`), read-only MCP tool annotations, and optional per-request `maxTotalChargeUsd` spend caps.
   - Zero PPE charges on container readiness probes (`GET /` with `x-apify-container-server-readiness-probe`), `GET /health`, `initialize`, `notifications/initialized`, or `tools/list`.

---

## What It Audits

- **Discovery Endpoints**: Concurrently probes `/.well-known/x402`, `/openapi.json`, `/llms.txt`, and `/favicon.ico` for directory and agent discoverability.
- **OpenAPI 3.x Hygiene**: Validates `info.contact.email`, verifies free operations explicitly declare `"security": []`, and automatically discovers paid operations annotated with `x-payment-info`.
- **Unpaid x402 v2 Challenge Verification** *(optional, zero spend)*:
  - Confirms unpaid calls return **HTTP `402 Payment Required`**.
  - Decodes and validates the Base64 **`PAYMENT-REQUIRED`** response header (and JSON body fallback).
  - Checks **`x402Version: 2`** (flags legacy v1 as `warn`), **CAIP-2 `network`** (`eip155:8453`, `eip155:84532`, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), **official Circle USDC contract/mint**, and valid EVM (`0x...`) or Solana (Base58) **`payTo`** addresses.
- **Informational Protocol Extension & ERC-8021 Builder-Code Awareness (`extensionsDetected`)**:
  - Passively extracts optional x402 v2 extensions (such as `erc8021`, `builderCode` / `builder-code`, ERC-8021 `0x...8021` calldata suffixes, and `bazaar` discovery metadata) from `/.well-known/x402` and `PAYMENT-REQUIRED` `extensions` into `extensionsDetected: string[]` **without penalizing endpoints that omit optional extensions**.
- **Streamable HTTP MCP Readiness** *(optional)*: Runs JSON-RPC `initialize` and `tools/list` against `/mcp` (or the manifest's `mcpEndpoint`), supporting both `application/json` and `text/event-stream` (SSE) responses and session headers.
- **Strict SSRF & DNS-Rebinding Protection**: Blocks `localhost`, loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges, cloud metadata (`169.254.169.254`), IPv6 ULA/mapped-IPv4, DNS rebinding, and redirects to internal hosts before sending any traffic.

---

## Pay-Per-Event (PPE) Pricing & `maxTotalChargeUsd` Spend Cap

SSRF-blocked and unreachable endpoints are **never billed** `endpoint-audited` or `manifest-checked`. Container readiness probes and MCP discovery methods (`initialize`, `tools/list`, `ping`) bill **$0.000**.

| Event Name | Event Title | Price (USD) | Billing Trigger |
| :--- | :--- | :---: | :--- |
| `actor-start` | Actor Run Initialized | **`$0.002`** | Charged once per batch run or MCP audit tool call after input validation |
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
  "timeoutMs": 10000,
  "maxTotalChargeUsd": 0.1
}
```

### Field Reference

| Field | Type | Default | Description |
| :--- | :--- | :---: | :--- |
| `urls` | `string[]` | *(required)* | 1–50 public `http://` or `https://` URLs (origin or specific paid route) |
| `probePaidRoutes` | `boolean` | `true` | Send unpaid requests to target / OpenAPI paid routes and verify HTTP `402` challenge |
| `checkMcp` | `boolean` | `true` | Probe `/mcp` (or manifest `mcpEndpoint`) with JSON-RPC `initialize` + `tools/list` |
| `timeoutMs` | `integer` | `10000` | Per-request HTTP timeout in milliseconds (`1000–60000`) |
| `maxTotalChargeUsd` | `number` | `0` | Optional PPE / MCP / x402 spend cap in USD (`0` = uncapped, max `100`). When `> 0`, stops auditing additional URLs before exceeding the cap |

---

## Output Structure & Real Examples

Every batch run produces three outputs linked in `.actor/output_schema.json`:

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
  "extensionsDetected": ["erc8021"],
  "charged": {
    "manifestChecked": true,
    "endpointAudited": true
  },
  "auditedAt": "2026-12-07T12:00:00.000Z"
}
```

---

## Use with Apify MCP, Direct Standby MCP & Autonomous x402 USDC Payments

### 1. Apify Hosted MCP Gateway (`mcp.apify.com`) — Claude Desktop / Cursor / Windsurf

```json
{
  "mcpServers": {
    "apify-x402-auditor": {
      "url": "https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN_OR_X402_PREPAID_TOKEN>"
      }
    }
  }
}
```

### 2. Direct Standby Streamable HTTP MCP Server (`https://xgbtxy--x402-endpoint-auditor.apify.actor/mcp`)

Connect directly to the Actor's native Standby `/mcp` endpoint to invoke `audit_x402_endpoint` and `batch_audit_x402_endpoints` with sub-second startup:

```json
{
  "mcpServers": {
    "x402-endpoint-auditor-standby": {
      "url": "https://xgbtxy--x402-endpoint-auditor.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN_OR_X402_PREPAID_TOKEN>"
      }
    }
  }
}
```

### 3. Autonomous x402 USDC Agent Payment (`agi.apify.com` + `awal` + `mcpc`)

AI agents without a pre-registered Apify account can pay with **Base / Solana USDC via x402** at `https://agi.apify.com/protocols/x402/prepaid-tokens` to mint a spend-capped prepaid Bearer token, then immediately call `mcp.apify.com` or Standby `/mcp`:

```bash
# 1. Settle an x402 USDC payment ($1 cap) via Coinbase Agentic Wallet (`awal`) to mint a prepaid Apify token
PREPAID_JSON=$(npx awal x402 pay "https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd" --max-amount 1000000 --json)
export APIFY_PREPAID_TOKEN=$(node -e 'console.log(JSON.parse(process.argv[1]).token)' "$PREPAID_JSON")

# 2. (Optional) Inspect remaining prepaid USD balance
curl -s "https://agi.apify.com/prepaid-tokens/balance" \
  -H "Authorization: Bearer $APIFY_PREPAID_TOKEN"

# 3A. Call Direct Standby MCP (`audit_x402_endpoint`) via `mcpc`
mcpc https://xgbtxy--x402-endpoint-auditor.apify.actor/mcp \
  --header "Authorization: Bearer $APIFY_PREPAID_TOKEN" \
  tools-call audit_x402_endpoint \
  url="https://cf-x402-mcp.yan8925298.workers.dev" \
  probePaidRoutes:=true \
  checkMcp:=true \
  maxTotalChargeUsd:=0.05

# 3B. Or call via Apify Hosted MCP Gateway (`mcp.apify.com`)
mcpc "https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor" \
  --header "Authorization: Bearer $APIFY_PREPAID_TOKEN" \
  tools-list
```

You can also run the zero-secret reference client included in [`examples/x402-apify-mcp-client.mjs`](./examples/x402-apify-mcp-client.mjs):

```bash
# Offline local Standby MCP roundtrip demo (zero tokens or secrets required)
npm run build
node examples/x402-apify-mcp-client.mjs

# Live Standby MCP call using an x402-minted prepaid token
APIFY_PREPAID_TOKEN="$APIFY_PREPAID_TOKEN" node examples/x402-apify-mcp-client.mjs --standby
```

### 4. Call via Apify TypeScript / JavaScript SDK (`apify-client`)

```ts
import { ApifyClient } from 'apify-client';

const client = new ApifyClient({ token: process.env.APIFY_PREPAID_TOKEN ?? process.env.APIFY_TOKEN });

const run = await client.actor('xgbtxy/x402-endpoint-auditor').call({
  urls: ['https://cf-x402-mcp.yan8925298.workers.dev'],
  probePaidRoutes: true,
  checkMcp: true,
  timeoutMs: 10000,
  maxTotalChargeUsd: 0.1,
});

const { items } = await client.dataset(run.defaultDatasetId).listItems();
const report = await client.keyValueStore(run.defaultKeyValueStoreId).getRecord('AUDIT_REPORT.md');
console.log(items[0].grade, items[0].readinessScore, items[0].extensionsDetected, String(report?.value ?? '').slice(0, 200));
```

### 5. Call via Apify REST API

```bash
curl -X POST "https://api.apify.com/v2/acts/a2tnNivanay48Y1vr/run-sync-get-dataset-items?token=$APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "urls": ["https://cf-x402-mcp.yan8925298.workers.dev"],
    "probePaidRoutes": true,
    "checkMcp": true,
    "timeoutMs": 10000,
    "maxTotalChargeUsd": 0.1
  }'
```

---

## Apify Console Quick-Publish Reference

| Apify Console Field | Copy-Paste Value |
| :--- | :--- |
| **Actor Slug / ID** | `xgbtxy/x402-endpoint-auditor` (`a2tnNivanay48Y1vr`) |
| **GitHub Repository URL** | `https://github.com/xgbtxy/x402-endpoint-auditor-actor` |
| **Title** | `x402 v2 & MCP Endpoint Compliance Auditor` |
| **Standby MCP Path** | `/mcp` (`"usesStandbyMode": true`, `"webServerMcpPath": "/mcp"`) |
| **Categories** | `AI`, `DEVELOPER_TOOLS`, `AUTOMATION` |
| **Pricing Model** | `Pay-Per-Event (PPE)` (`.actor/pay_per_event.json`) |
| **PPE Event 1** | `actor-start` — `$0.002` *(Actor Run Initialized)* |
| **PPE Event 2** | `manifest-checked` — `$0.005` *(Manifest / OpenAPI / MCP Discovered & Parsed)* |
| **PPE Event 3** | `endpoint-audited` — `$0.02` *(Endpoint Audited)* |

---

## Local Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
npm run dry-run
node examples/x402-apify-mcp-client.mjs
```

MIT licensed.

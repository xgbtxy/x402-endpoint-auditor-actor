# x402 Endpoint Auditor (Apify Actor)

Pay-Per-Event Actor that audits public endpoints for **x402 v2** and **MCP** compliance and returns a 0–100 `readinessScore`, an A–F `grade`, and structured `checks[]` with remediation. Pure HTTP, no browser.

## What it checks
- Discovery: `/.well-known/x402`, `/openapi.json`, `/llms.txt`, `/favicon.ico`
- OpenAPI: `info.contact.email`, free routes declare `"security": []`, paid routes via `x-payment-info`
- MCP (optional): JSON-RPC `initialize` + `tools/list` on `/mcp` or the manifest `mcpEndpoint`
- Paid routes (optional, **no payment is ever sent**): HTTP `402`, Base64 `PAYMENT-REQUIRED` header (and body), `x402Version` (2 pass, 1 warn), CAIP-2 `network`, official USDC asset, valid `payTo`
- SSRF guard: localhost, loopback, RFC1918, link-local, IPv6 loopback/ULA, DNS rebinding and redirects to internal hosts are rejected

## Input
| Field | Default | Notes |
|---|---|---|
| `urls` | – | 1–50 public http/https URLs (origin or paid route) |
| `probePaidRoutes` | `true` | Unpaid 402 probing |
| `checkMcp` | `true` | MCP handshake |
| `timeoutMs` | `10000` | Per request |

## Output
- Dataset: one item per URL (`status`, `readinessScore`, `grade`, `checks[]`)
- Key-value store: `AUDIT_REPORT.md`, `OUTPUT` (summary + charge ledger)

## Pricing (Pay-Per-Event)
| Event | USD |
|---|---|
| `actor-start` | 0.002 |
| `manifest-checked` | 0.005 (manifest/OpenAPI/MCP found and parsed) |
| `endpoint-audited` | 0.020 (audit completed against a reachable origin) |

SSRF-blocked and unreachable endpoints are never billed `endpoint-audited` or `manifest-checked`.

## Scoring
Each check has a weight; pass = 100%, warn = 50%, fail = 0%. Grade: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, else F.

## Development
```
npm install
npx tsc --noEmit
npm test
npm run dry-run   # offline mock fetch demo
```

MIT licensed.

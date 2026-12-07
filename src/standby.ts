import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { runAudit } from './actor.js';
import { ChargeTracker, PPE_PRICES_USD, type ChargeClient } from './charging.js';
import { ssrfViolationDns } from './ssrf.js';
import { HttpUrlSchema, type FetchLike } from './types.js';

export const ACTOR_VERSION = '0.2.0';
export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

const MAX_RPC_BODY_BYTES = 1_000_000;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
};

const TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const STANDBY_MCP_TOOLS = [
  {
    name: 'audit_x402_endpoint',
    title: 'Audit Single x402 & MCP Endpoint',
    description:
      'Audit a single public HTTP origin or paid route for x402 v2 payment compliance (HTTP 402 challenge, Base64 PAYMENT-REQUIRED header, CAIP-2 network, official Circle USDC asset, payTo, optional ERC-8021 builder-code extensions), OpenAPI discovery, and Streamable HTTP MCP readiness. No payment is ever sent; SSRF-blocked or unreachable targets never bill manifest-checked or endpoint-audited.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          description:
            'Public http:// or https:// URL (an origin such as https://api.example.com or a paid route such as https://api.example.com/api/price).',
        },
        probePaidRoutes: {
          type: 'boolean',
          default: true,
          description:
            'Send unpaid HTTP requests to validate HTTP 402 challenges and PAYMENT-REQUIRED headers (no payment is ever sent).',
        },
        checkMcp: {
          type: 'boolean',
          default: true,
          description: 'Probe /mcp (or manifest mcpEndpoint) with JSON-RPC initialize and tools/list.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: 60000,
          default: 10000,
          description: 'Per-request HTTP fetch timeout in milliseconds (1000-60000).',
        },
        maxTotalChargeUsd: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description:
            'Optional Pay-Per-Event / MCP / x402 spend cap in USD for this call (when > 0, stops before any PPE charge that would exceed this cap).',
        },
      },
    },
    annotations: TOOL_ANNOTATIONS,
  },
  {
    name: 'batch_audit_x402_endpoints',
    title: 'Batch Audit x402 & MCP Endpoints',
    description:
      'Audit 1 to 50 public HTTP origins or paid routes for x402 v2 payment compliance, OpenAPI discovery, optional ERC-8021 builder-code extensions, and Streamable HTTP MCP readiness, with optional maxTotalChargeUsd PPE spend cap.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['urls'],
      properties: {
        urls: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'string',
            format: 'uri',
          },
          description: '1-50 public http:// or https:// URLs to audit.',
        },
        probePaidRoutes: {
          type: 'boolean',
          default: true,
          description:
            'Send unpaid HTTP requests to validate HTTP 402 challenges and PAYMENT-REQUIRED headers (no payment is ever sent).',
        },
        checkMcp: {
          type: 'boolean',
          default: true,
          description: 'Probe /mcp (or manifest mcpEndpoint) with JSON-RPC initialize and tools/list.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: 60000,
          default: 10000,
          description: 'Per-request HTTP fetch timeout in milliseconds (1000-60000).',
        },
        maxTotalChargeUsd: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description:
            'Optional Pay-Per-Event / MCP / x402 spend cap in USD for this batch (when > 0, stops auditing additional URLs once the next PPE event would exceed this cap).',
        },
      },
    },
    annotations: TOOL_ANNOTATIONS,
  },
] as const;

const SingleAuditToolSchema = z
  .object({
    url: HttpUrlSchema,
    probePaidRoutes: z.boolean().optional(),
    checkMcp: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
    maxTotalChargeUsd: z.number().min(0).max(100).optional(),
  })
  .strict();

const BatchAuditToolSchema = z
  .object({
    urls: z.array(HttpUrlSchema).min(1).max(50),
    probePaidRoutes: z.boolean().optional(),
    checkMcp: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
    maxTotalChargeUsd: z.number().min(0).max(100).optional(),
  })
  .strict();

export interface StandbyDeps {
  fetch?: FetchLike;
  guard?: (url: string) => Promise<string | null>;
  chargeClient?: ChargeClient;
  port?: number;
}

export interface StandbyServerHandle {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJsonRpcResult(
  res: ServerResponse,
  id: string | number | null,
  result: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  sendJson(res, 200, { jsonrpc: '2.0', id, result }, extraHeaders);
}

function sendJsonRpcError(
  res: ServerResponse,
  httpStatus: number,
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): void {
  sendJson(res, httpStatus, {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  });
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_RPC_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

export function resolveStandbyPort(explicitPort?: number): number {
  if (explicitPort !== undefined) return explicitPort;
  const raw = process.env.ACTOR_WEB_SERVER_PORT || process.env.APIFY_CONTAINER_PORT || '4321';
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 4321;
}

export function createStandbyServer(deps: StandbyDeps = {}): Server {
  const fetchFn: FetchLike = deps.fetch ?? ((url, init) => fetch(url, init));
  // Use full DNS-rebinding SSRF guard whenever running with live fetch unless overridden.
  const guardFn = deps.guard ?? (deps.fetch ? undefined : ssrfViolationDns);

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

      if (method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      if (method === 'GET' && req.headers['x-apify-container-server-readiness-probe'] !== undefined) {
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
        });
        res.end('Ready');
        return;
      }

      if (method === 'GET' && pathname === '/') {
        sendJson(res, 200, {
          actor: 'xgbtxy/x402-endpoint-auditor',
          version: ACTOR_VERSION,
          mode: 'standby-mcp',
          mcpEndpoint: '/mcp',
          payPerEvent: {
            'actor-start': PPE_PRICES_USD['actor-start'],
            'manifest-checked': PPE_PRICES_USD['manifest-checked'],
            'endpoint-audited': PPE_PRICES_USD['endpoint-audited'],
          },
          apifyMcpUrl: 'https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor',
          x402AgiPrepaidUrl: 'https://agi.apify.com/protocols/x402/prepaid-tokens',
        });
        return;
      }

      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          mode: 'standby-mcp',
          version: ACTOR_VERSION,
        });
        return;
      }

      if (pathname === '/mcp' || pathname === '/mcp/') {
        if (method !== 'POST') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed. Send Streamable HTTP MCP JSON-RPC 2.0 POST requests to /mcp.' },
            { Allow: 'POST, OPTIONS' },
          );
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req);
        } catch (err) {
          if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
            sendJsonRpcError(res, 413, null, -32600, 'Request payload exceeds 1 MB limit');
            return;
          }
          sendJsonRpcError(res, 400, null, -32700, 'Parse error');
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          sendJsonRpcError(res, 400, null, -32700, 'Parse error');
          return;
        }

        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          sendJsonRpcError(res, 400, null, -32600, 'Invalid Request');
          return;
        }

        const rpc = parsed as Record<string, unknown>;
        const rawId = rpc.id;
        const rpcId: string | number | null =
          typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;

        if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || rpc.method.trim() === '') {
          sendJsonRpcError(res, 400, rpcId, -32600, 'Invalid Request');
          return;
        }

        // JSON-RPC 2.0 Notifications (including notifications/initialized) carry no id -> HTTP 202 empty body
        if (rawId === undefined) {
          res.writeHead(202, CORS_HEADERS);
          res.end();
          return;
        }

        if (typeof rawId !== 'string' && typeof rawId !== 'number' && rawId !== null) {
          sendJsonRpcError(res, 400, null, -32600, 'Invalid Request: id must be string, number, or null');
          return;
        }

        const params =
          rpc.params && typeof rpc.params === 'object' && !Array.isArray(rpc.params)
            ? (rpc.params as Record<string, unknown>)
            : {};

        switch (rpc.method) {
          case 'initialize': {
            const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
            sendJsonRpcResult(
              res,
              rpcId,
              {
                protocolVersion,
                capabilities: {
                  tools: { listChanged: false },
                },
                serverInfo: {
                  name: 'x402-endpoint-auditor',
                  title: 'x402 v2 & MCP Endpoint Compliance Auditor',
                  version: ACTOR_VERSION,
                },
              },
              { 'Mcp-Protocol-Version': protocolVersion },
            );
            return;
          }

          case 'ping': {
            sendJsonRpcResult(res, rpcId, {});
            return;
          }

          case 'resources/list': {
            sendJsonRpcResult(res, rpcId, { resources: [] });
            return;
          }

          case 'prompts/list': {
            sendJsonRpcResult(res, rpcId, { prompts: [] });
            return;
          }

          case 'tools/list': {
            sendJsonRpcResult(res, rpcId, { tools: STANDBY_MCP_TOOLS });
            return;
          }

          case 'tools/call': {
            const toolName = params.name;
            const rawArgs = params.arguments ?? {};

            if (typeof toolName !== 'string' || !toolName) {
              sendJsonRpcError(res, 200, rpcId, -32602, 'Invalid params: missing tool name');
              return;
            }

            if (toolName === 'audit_x402_endpoint') {
              const parsedArgs = SingleAuditToolSchema.safeParse(rawArgs);
              if (!parsedArgs.success) {
                sendJsonRpcResult(res, rpcId, {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({ error: 'Invalid tool arguments', issues: parsedArgs.error.issues }),
                    },
                  ],
                  isError: true,
                });
                return;
              }

              const { url, probePaidRoutes, checkMcp, timeoutMs, maxTotalChargeUsd } = parsedArgs.data;
              const tracker = new ChargeTracker(deps.chargeClient);
              const { reports, report, summary } = await runAudit(
                {
                  urls: [url],
                  ...(probePaidRoutes !== undefined ? { probePaidRoutes } : {}),
                  ...(checkMcp !== undefined ? { checkMcp } : {}),
                  ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                  ...(maxTotalChargeUsd !== undefined ? { maxTotalChargeUsd } : {}),
                },
                {
                  fetch: fetchFn,
                  ...(guardFn ? { guard: guardFn } : {}),
                  tracker,
                },
              );

              const payload = {
                report: reports[0] ?? null,
                markdown: report,
                summary,
              };
              sendJsonRpcResult(res, rpcId, {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              });
              return;
            }

            if (toolName === 'batch_audit_x402_endpoints') {
              const parsedArgs = BatchAuditToolSchema.safeParse(rawArgs);
              if (!parsedArgs.success) {
                sendJsonRpcResult(res, rpcId, {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({ error: 'Invalid tool arguments', issues: parsedArgs.error.issues }),
                    },
                  ],
                  isError: true,
                });
                return;
              }

              const tracker = new ChargeTracker(deps.chargeClient);
              const { reports, report, summary } = await runAudit(parsedArgs.data, {
                fetch: fetchFn,
                ...(guardFn ? { guard: guardFn } : {}),
                tracker,
              });

              const payload = {
                reports,
                markdown: report,
                summary,
              };
              sendJsonRpcResult(res, rpcId, {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              });
              return;
            }

            sendJsonRpcError(res, 200, rpcId, -32602, `Unknown tool: ${toolName}`);
            return;
          }

          default: {
            sendJsonRpcError(res, 200, rpcId, -32601, `Method not found: ${rpc.method}`);
            return;
          }
        }
      }

      sendJson(res, 404, { error: 'Not Found', mcpEndpoint: '/mcp' });
    } catch (err) {
      if (!res.headersSent) {
        sendJsonRpcError(
          res,
          500,
          null,
          -32603,
          err instanceof Error ? err.message : 'Internal server error',
        );
      } else {
        res.end();
      }
    }
  });
}

export async function startStandbyServer(deps: StandbyDeps = {}): Promise<StandbyServerHandle> {
  const server = createStandbyServer(deps);
  const listenPort = resolveStandbyPort(deps.port);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const actualPort = addr?.port ?? listenPort;

  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

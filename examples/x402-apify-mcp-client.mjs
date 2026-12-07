#!/usr/bin/env node
/**
 * Zero-secret autonomous x402 USDC -> Apify AGI Prepaid Token -> Streamable HTTP MCP client example
 * for `xgbtxy/x402-endpoint-auditor` (Actor ID: a2tnNivanay48Y1vr, v0.2.0 Dual-Mode).
 *
 * Supported execution modes:
 *   1. Local offline smoke demo (zero env vars / zero secrets required, run after `npm run build`):
 *        node examples/x402-apify-mcp-client.mjs
 *
 *   2. Live Direct Standby MCP Server with an x402 prepaid token (minted via agi.apify.com):
 *        # Step A: Mint a $1 spend-capped Apify token via x402 USDC (Base / Solana)
 *        # npx awal x402 pay "https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd" --max-amount 1000000 --json
 *        # Step B: Pass the minted prepaid token to this MCP client
 *        APIFY_PREPAID_TOKEN="<minted_token>" node examples/x402-apify-mcp-client.mjs --standby
 *
 *   3. Live Apify Hosted MCP Gateway (`https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor`):
 *        APIFY_PREPAID_TOKEN="<minted_token>" node examples/x402-apify-mcp-client.mjs --apify-mcp
 *
 *   4. Probe Apify AGI's live HTTP 402 x402 challenge without spending funds:
 *        node examples/x402-apify-mcp-client.mjs --probe-agi
 */

export const APIFY_X402_PREPAID_URL = 'https://agi.apify.com/protocols/x402/prepaid-tokens';
export const APIFY_PREPAID_BALANCE_URL = 'https://agi.apify.com/prepaid-tokens/balance';
export const APIFY_MCP_GATEWAY_URL = 'https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor';
export const DIRECT_STANDBY_MCP_URL = 'https://xgbtxy--x402-endpoint-auditor.apify.actor/mcp';

/**
 * Sends an unpaid GET request to Apify AGI's x402 prepaid-tokens endpoint and decodes
 * the HTTP 402 PAYMENT-REQUIRED challenge so an x402 wallet can inspect network/asset/price.
 */
export async function probeAgiX402Challenge(amountUsd = 1, fetchImpl = fetch) {
  const url = `${APIFY_X402_PREPAID_URL}?amount=${encodeURIComponent(String(amountUsd))}&currency=usd`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  const paymentHeader = res.headers.get('payment-required');
  let decodedHeader = null;
  if (paymentHeader) {
    try {
      decodedHeader = JSON.parse(Buffer.from(paymentHeader, 'base64').toString('utf8'));
    } catch {
      decodedHeader = null;
    }
  }

  let bodyJson = null;
  try {
    bodyJson = await res.json();
  } catch {
    bodyJson = null;
  }

  return {
    url,
    httpStatus: res.status,
    challenge: decodedHeader ?? bodyJson,
  };
}

/**
 * Checks remaining USD balance on a spend-capped prepaid token minted by agi.apify.com.
 */
export async function getPrepaidTokenBalance(prepaidToken, fetchImpl = fetch) {
  const res = await fetchImpl(APIFY_PREPAID_BALANCE_URL, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${prepaidToken}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Balance check failed with HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Minimal zero-dependency Streamable HTTP MCP JSON-RPC 2.0 client (protocolVersion 2025-06-18).
 */
export class StreamableHttpMcpClient {
  constructor(mcpUrl, { bearerToken, fetchImpl = fetch } = {}) {
    this.mcpUrl = mcpUrl;
    this.bearerToken = bearerToken;
    this.fetchImpl = fetchImpl;
    this.sessionId = null;
    this.nextId = 1;
  }

  buildHeaders() {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.bearerToken) headers.Authorization = `Bearer ${this.bearerToken}`;
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    return headers;
  }

  async parseRpcResponse(res) {
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    const text = await res.text();
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const dataLine = text
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('data:'));
      if (!dataLine) throw new Error(`Empty SSE stream (HTTP ${res.status})`);
      return JSON.parse(dataLine.slice(5).trim());
    }
    return JSON.parse(text);
  }

  async request(method, params = {}) {
    const id = this.nextId++;
    const res = await this.fetchImpl(this.mcpUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const body = await this.parseRpcResponse(res);
    if (body.error) {
      throw new Error(`MCP JSON-RPC error (${body.error.code}): ${body.error.message}`);
    }
    return body.result;
  }

  async notify(method, params = {}) {
    const res = await this.fetchImpl(this.mcpUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
    });
    if (res.status !== 202 && res.status !== 200 && res.status !== 204) {
      throw new Error(`Unexpected notification status HTTP ${res.status}`);
    }
    return res.status;
  }

  async handshake() {
    const initResult = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'x402-apify-mcp-example', version: '0.2.0' },
    });
    const notifyStatus = await this.notify('notifications/initialized');
    return { initResult, notifyStatus };
  }
}

async function runLocalSelfContainedDemo() {
  const { startStandbyServer } = await import('../dist/standby.js');
  const { challengeV2, goodSite, makeMockFetch } = await import('../dist/mock.js');

  const demoOrigin = 'https://erc8021-demo.example.com';
  const challengeWithBuilderCode = {
    ...challengeV2(),
    extensions: {
      erc8021: { builderCode: 'xgbtxy_auditor' },
    },
  };
  const routes = goodSite(demoOrigin, challengeWithBuilderCode);

  const standby = await startStandbyServer({
    port: 0,
    fetch: makeMockFetch(routes),
    chargeClient: { charge: async () => undefined },
  });

  try {
    const client = new StreamableHttpMcpClient(`${standby.url}/mcp`);
    const { initResult, notifyStatus } = await client.handshake();
    const { tools } = await client.request('tools/list');
    const callResult = await client.request('tools/call', {
      name: 'audit_x402_endpoint',
      arguments: {
        url: `${demoOrigin}/api/price`,
        probePaidRoutes: true,
        checkMcp: true,
        maxTotalChargeUsd: 0.05,
      },
    });

    const parsed = callResult.structuredContent ?? JSON.parse(callResult.content[0].text);
    console.log(
      JSON.stringify(
        {
          mode: 'local-standby-mcp-demo',
          x402Flow: {
            step1_mintPrepaidToken: `${APIFY_X402_PREPAID_URL}?amount=1&currency=usd`,
            step2_apifyMcpGateway: APIFY_MCP_GATEWAY_URL,
            step2_directStandbyMcp: DIRECT_STANDBY_MCP_URL,
          },
          negotiatedProtocol: initResult.protocolVersion,
          initializedNotificationHttpStatus: notifyStatus,
          discoveredTools: tools.map((t) => t.name),
          auditedUrl: parsed.report.url,
          readinessScore: parsed.report.readinessScore,
          grade: parsed.report.grade,
          extensionsDetected: parsed.report.extensionsDetected,
          totalChargedUsd: parsed.summary.totalChargedUsd,
        },
        null,
        2,
      ),
    );
  } finally {
    await standby.close();
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));

  if (args.has('--probe-agi')) {
    const probe = await probeAgiX402Challenge(1);
    console.log(JSON.stringify(probe, null, 2));
    return;
  }

  // Read token purely from caller's environment at runtime (zero secrets stored in code).
  const bearerToken = process.env.APIFY_PREPAID_TOKEN || process.env.APIFY_TOKEN;
  const targetUrl = process.env.TARGET_URL || 'https://cf-x402-mcp.yan8925298.workers.dev';

  if (!bearerToken && !process.env.MCP_SERVER_URL) {
    await runLocalSelfContainedDemo();
    return;
  }

  const useGateway = args.has('--apify-mcp');
  const mcpUrl =
    process.env.MCP_SERVER_URL || (useGateway ? APIFY_MCP_GATEWAY_URL : DIRECT_STANDBY_MCP_URL);

  const client = new StreamableHttpMcpClient(mcpUrl, { bearerToken });
  const { initResult } = await client.handshake();
  const { tools } = await client.request('tools/list');

  const toolName = tools.some((t) => t.name === 'audit_x402_endpoint')
    ? 'audit_x402_endpoint'
    : 'xgbtxy-slash-x402-endpoint-auditor';

  const toolArgs =
    toolName === 'audit_x402_endpoint'
      ? { url: targetUrl, probePaidRoutes: true, checkMcp: true, maxTotalChargeUsd: 0.05 }
      : { urls: [targetUrl], probePaidRoutes: true, checkMcp: true, maxTotalChargeUsd: 0.05 };

  const result = await client.request('tools/call', {
    name: toolName,
    arguments: toolArgs,
  });

  console.log(
    JSON.stringify(
      {
        mcpUrl,
        protocolVersion: initResult.protocolVersion,
        toolCalled: toolName,
        result,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});

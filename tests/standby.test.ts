import { afterEach, describe, expect, it } from 'vitest';
import { runAudit } from '../src/actor.js';
import { auditEndpoint } from '../src/auditor.js';
import { ChargeTracker } from '../src/charging.js';
import { b64, challengeV2, goodSite, makeMockFetch } from '../src/mock.js';
import { startStandbyServer, type StandbyServerHandle } from '../src/standby.js';

const GOOD_ORIGIN = 'https://good.example.com';
const SECOND_ORIGIN = 'https://second.example.com';
const THIRD_ORIGIN = 'https://third.example.com';

function createChargeRecorder() {
  const events: { eventName: string; count: number }[] = [];
  return {
    events,
    client: {
      charge: async ({ eventName, count = 1 }: { eventName: string; count?: number }) => {
        events.push({ eventName, count });
      },
    },
    countOf(name: string): number {
      return events.filter((e) => e.eventName === name).reduce((a, e) => a + e.count, 0);
    },
  };
}

describe('Standby Streamable HTTP MCP Server & v0.2.0 features', () => {
  let handle: StandbyServerHandle | undefined;

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = undefined;
    }
  });

  it('returns HTTP 200 "Ready" on Apify readiness probe with ZERO PPE charges', async () => {
    const recorder = createChargeRecorder();
    handle = await startStandbyServer({
      port: 0,
      fetch: makeMockFetch({}),
      chargeClient: recorder.client,
    });

    const res = await fetch(`${handle.url}/`, {
      headers: { 'x-apify-container-server-readiness-probe': '1' },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('Ready');
    expect(recorder.events).toHaveLength(0);
  });

  it('serves GET /, GET /health, and OPTIONS /mcp CORS headers with zero PPE charges', async () => {
    const recorder = createChargeRecorder();
    handle = await startStandbyServer({
      port: 0,
      fetch: makeMockFetch({}),
      chargeClient: recorder.client,
    });

    const metaRes = await fetch(`${handle.url}/`);
    expect(metaRes.status).toBe(200);
    const meta = await metaRes.json();
    expect(meta).toEqual({
      actor: 'xgbtxy/x402-endpoint-auditor',
      version: '0.2.0',
      mode: 'standby-mcp',
      mcpEndpoint: '/mcp',
      payPerEvent: {
        'actor-start': 0.002,
        'manifest-checked': 0.005,
        'endpoint-audited': 0.02,
      },
      apifyMcpUrl: 'https://mcp.apify.com?tools=xgbtxy/x402-endpoint-auditor',
      x402AgiPrepaidUrl: 'https://agi.apify.com/protocols/x402/prepaid-tokens',
    });

    const healthRes = await fetch(`${handle.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      mode: 'standby-mcp',
      version: '0.2.0',
    });

    const optRes = await fetch(`${handle.url}/mcp`, { method: 'OPTIONS' });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(optRes.headers.get('access-control-allow-methods')).toContain('POST');
    expect(optRes.headers.get('access-control-allow-headers')).toContain('Mcp-Protocol-Version');
    expect(recorder.events).toHaveLength(0);
  });

  it('negotiates MCP initialize versions and returns HTTP 202 empty body for notifications/initialized', async () => {
    const recorder = createChargeRecorder();
    handle = await startStandbyServer({
      port: 0,
      fetch: makeMockFetch({}),
      chargeClient: recorder.client,
    });

    // Default / unknown version falls back to 2025-06-18
    const initDefault = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(initDefault.status).toBe(200);
    const initDefaultJson = await initDefault.json();
    expect(initDefaultJson.result).toEqual({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: 'x402-endpoint-auditor',
        title: 'x402 v2 & MCP Endpoint Compliance Auditor',
        version: '0.2.0',
      },
    });

    // Supported versions negotiate 1:1
    for (const ver of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      const r = await fetch(`${handle.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ver, method: 'initialize', params: { protocolVersion: ver } }),
      });
      const body = await r.json();
      expect(body.result.protocolVersion).toBe(ver);
      expect(r.headers.get('mcp-protocol-version')).toBe(ver);
    }

    // notifications/initialized -> 202 Accepted with empty body
    const notifRes = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(notifRes.status).toBe(202);
    expect(await notifRes.text()).toBe('');

    // ping, resources/list, prompts/list
    for (const [method, expected] of [
      ['ping', {}],
      ['resources/list', { resources: [] }],
      ['prompts/list', { prompts: [] }],
    ] as const) {
      const r = await fetch(`${handle.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method }),
      });
      expect(r.status).toBe(200);
      expect((await r.json()).result).toEqual(expected);
    }

    expect(recorder.events).toHaveLength(0);
  });

  it('exposes strict JSON schemas and read-only annotations on tools/list', async () => {
    handle = await startStandbyServer({ port: 0, fetch: makeMockFetch({}) });

    const res = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    expect(res.status).toBe(200);
    const { result } = await res.json();
    expect(result.tools).toHaveLength(2);
    expect(result.tools.map((t: any) => t.name)).toEqual([
      'audit_x402_endpoint',
      'batch_audit_x402_endpoints',
    ]);

    for (const tool of result.tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.properties.maxTotalChargeUsd).toMatchObject({
        type: 'number',
        minimum: 0,
        maximum: 100,
      });
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
    }
  });

  it('returns HTTP 400 -32700 for malformed JSON and HTTP 400 -32600 for invalid JSON-RPC objects', async () => {
    handle = await startStandbyServer({ port: 0, fetch: makeMockFetch({}) });

    const badJson = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0", broken',
    });
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error.code).toBe(-32700);

    for (const invalidPayload of ['123', '[]', 'null', '{"jsonrpc":"2.0","id":1}', '{"id":1,"method":"ping"}']) {
      const r = await fetch(`${handle.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: invalidPayload,
      });
      expect(r.status).toBe(400);
      expect((await r.json()).error.code).toBe(-32600);
    }
  });

  it('executes audit_x402_endpoint and batch_audit_x402_endpoints with accurate PPE charging', async () => {
    const recorder = createChargeRecorder();
    const routes = {
      ...goodSite(GOOD_ORIGIN),
      ...goodSite(SECOND_ORIGIN),
    };
    handle = await startStandbyServer({
      port: 0,
      fetch: makeMockFetch(routes),
      chargeClient: recorder.client,
    });

    // Single endpoint audit
    const singleRes = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'audit_x402_endpoint',
          arguments: { url: `${GOOD_ORIGIN}/api/price` },
        },
      }),
    });
    expect(singleRes.status).toBe(200);
    const singleJson = await singleRes.json();
    expect(singleJson.result.isError).toBe(false);
    const singleData = singleJson.result.structuredContent;
    expect(singleData.report.readinessScore).toBe(100);
    expect(singleData.report.grade).toBe('A');
    expect(singleData.markdown).toContain('# x402 Endpoint Audit Report');
    expect(singleData.summary.totalChargedUsd).toBe(0.027);
    expect(recorder.countOf('actor-start')).toBe(1);
    expect(recorder.countOf('manifest-checked')).toBe(1);
    expect(recorder.countOf('endpoint-audited')).toBe(1);

    // Batch endpoint audit
    const batchRes = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'batch_audit_x402_endpoints',
          arguments: { urls: [GOOD_ORIGIN, SECOND_ORIGIN] },
        },
      }),
    });
    expect(batchRes.status).toBe(200);
    const batchData = (await batchRes.json()).result.structuredContent;
    expect(batchData.reports).toHaveLength(2);
    expect(batchData.summary.totalChargedUsd).toBe(0.052);
    expect(recorder.countOf('actor-start')).toBe(2);
    expect(recorder.countOf('manifest-checked')).toBe(3);
    expect(recorder.countOf('endpoint-audited')).toBe(3);
  });

  it('never charges manifest-checked or endpoint-audited for SSRF-blocked or unreachable targets via MCP', async () => {
    const recorder = createChargeRecorder();
    const mockFetch = makeMockFetch({});
    handle = await startStandbyServer({
      port: 0,
      fetch: mockFetch,
      chargeClient: recorder.client,
    });

    const ssrfRes = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'audit_x402_endpoint',
          arguments: { url: 'http://169.254.169.254/latest/meta-data/' },
        },
      }),
    });
    const ssrfPayload = (await ssrfRes.json()).result.structuredContent;
    expect(ssrfPayload.report.status).toBe('blocked');
    expect(mockFetch.calls).toHaveLength(0);
    expect(recorder.countOf('manifest-checked')).toBe(0);
    expect(recorder.countOf('endpoint-audited')).toBe(0);
    expect(recorder.countOf('actor-start')).toBe(1);

    // Unreachable target
    await handle.close();
    const recorderDown = createChargeRecorder();
    handle = await startStandbyServer({
      port: 0,
      fetch: (async () => {
        throw new Error('ENOTFOUND');
      }) as any,
      chargeClient: recorderDown.client,
    });
    const downRes = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'audit_x402_endpoint',
          arguments: { url: 'https://unreachable.example.com/api' },
        },
      }),
    });
    const downPayload = (await downRes.json()).result.structuredContent;
    expect(downPayload.report.status).toBe('unreachable');
    expect(recorderDown.countOf('manifest-checked')).toBe(0);
    expect(recorderDown.countOf('endpoint-audited')).toBe(0);
  });

  it('enforces maxTotalChargeUsd spend cap in both runAudit and Standby MCP batch tool', async () => {
    const routes = {
      ...goodSite(GOOD_ORIGIN),
      ...goodSite(SECOND_ORIGIN),
      ...goodSite(THIRD_ORIGIN),
    };
    const mockFetch = makeMockFetch(routes);
    const recorder = createChargeRecorder();

    handle = await startStandbyServer({
      port: 0,
      fetch: mockFetch,
      chargeClient: recorder.client,
    });

    // Cap = $0.03: actor-start ($0.002) + 1st URL ($0.005 + $0.020) = $0.027 <= $0.03.
    // Next URL would add >= $0.020 ($0.047 > $0.03), so URLs 2 & 3 are skipped without probing!
    const res = await fetch(`${handle.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 30,
        method: 'tools/call',
        params: {
          name: 'batch_audit_x402_endpoints',
          arguments: {
            urls: [GOOD_ORIGIN, SECOND_ORIGIN, THIRD_ORIGIN],
            maxTotalChargeUsd: 0.03,
          },
        },
      }),
    });
    const payload = (await res.json()).result.structuredContent;
    expect(payload.reports).toHaveLength(1);
    expect(payload.reports[0].origin).toBe(GOOD_ORIGIN);
    expect(payload.summary.totalChargedUsd).toBe(0.027);
    expect(payload.summary.budgetCapReached).toBe(true);
    expect(payload.summary.skippedDueToBudget).toBe(2);
    expect(mockFetch.calls.some((c) => c.includes(SECOND_ORIGIN))).toBe(false);
    expect(mockFetch.calls.some((c) => c.includes(THIRD_ORIGIN))).toBe(false);

    // Ultra-tiny cap below actor-start ($0.001 < $0.002) charges $0
    const tinyTracker = new ChargeTracker({ charge: async () => undefined });
    const tinyRes = await runAudit(
      { urls: [GOOD_ORIGIN], maxTotalChargeUsd: 0.001 },
      { fetch: makeMockFetch(routes), tracker: tinyTracker },
    );
    expect(tinyRes.reports).toHaveLength(0);
    expect(tinyRes.summary.totalChargedUsd).toBe(0);
    expect(tinyRes.summary.budgetCapReached).toBe(true);
  });

  it('extracts optional erc8021 / builderCode extensionsDetected without penalizing servers without extensions', async () => {
    const opts = { probePaidRoutes: true, checkMcp: true, timeoutMs: 5000 };

    // 1. Standard compliant server WITHOUT extensions still scores 100 / A with extensionsDetected = []
    const plainReport = await auditEndpoint(`${GOOD_ORIGIN}/api/price`, opts, {
      fetch: makeMockFetch(goodSite(GOOD_ORIGIN)),
    });
    expect(plainReport.readinessScore).toBe(100);
    expect(plainReport.grade).toBe('A');
    expect(plainReport.extensionsDetected).toEqual([]);

    // 2. Server advertising ERC-8021 & builderCode in /.well-known/x402 and PAYMENT-REQUIRED header
    const extChallenge = {
      ...challengeV2({
        extra: {
          name: 'USD Coin',
          version: '2',
          dataSuffix: '0x0b6d795f61707000070280218021802180218021802180218021',
        },
      }),
      extensions: {
        'builder-code': { app: 'xgbtxy_auditor' },
        bazaar: { discoverable: true },
      },
    };
    const extRoutes = goodSite(SECOND_ORIGIN, extChallenge);
    extRoutes[`${SECOND_ORIGIN}/.well-known/x402`] = {
      body: {
        x402Version: 2,
        mcpEndpoint: '/mcp',
        extensions: { erc8021: { schema: 2 } },
        builderCode: 'xgbtxy_auditor',
      },
    };
    extRoutes[`${SECOND_ORIGIN}/api/price`] = {
      status: 402,
      headers: { 'payment-required': b64(extChallenge) },
      body: extChallenge,
    };

    const extReport = await auditEndpoint(`${SECOND_ORIGIN}/api/price`, opts, {
      fetch: makeMockFetch(extRoutes),
    });
    expect(extReport.readinessScore).toBe(100);
    expect(extReport.grade).toBe('A');
    expect(extReport.extensionsDetected).toContain('erc8021');
    expect(extReport.extensionsDetected).toContain('builderCode');
    expect(extReport.extensionsDetected).toContain('builder-code');
    expect(extReport.extensionsDetected).toContain('bazaar');
  });
});

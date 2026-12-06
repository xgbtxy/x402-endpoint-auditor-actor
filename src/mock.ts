import type { FetchLike } from './types.js';

export interface MockSpec {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export type MockHandler = MockSpec | ((init: RequestInit | undefined) => MockSpec);

export const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64');

export const GOOD_PAY_TO = '0x1111111111111111111111111111111111111111';

export function challengeV2(overrides: Record<string, unknown> = {}) {
  return {
    x402Version: 2,
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:8453',
        asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        amount: '10000',
        payTo: GOOD_PAY_TO,
        ...overrides,
      },
    ],
  };
}

/** Builds an offline fetch mock keyed by "METHOD url" or just "url". Unknown routes return 404. */
export function makeMockFetch(routes: Record<string, MockHandler>): FetchLike & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push(`${method} ${url}`);
    const h = routes[`${method} ${url}`] ?? routes[url];
    const spec: MockSpec = h ? (typeof h === 'function' ? h(init) : h) : { status: 404, body: 'not found' };
    const body = spec.body === undefined ? '' : typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body);
    return new Response(body, { status: spec.status ?? 200, headers: spec.headers ?? {} });
  }) as FetchLike & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export function mcpHandler(tools: unknown[] = [{ name: 'price', description: 'Get price' }]): MockHandler {
  return (init) => {
    const req = JSON.parse(String(init?.body ?? '{}'));
    if (req.method === 'initialize') {
      return { body: { jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'demo', version: '1.0.0' }, capabilities: { tools: {} } } } };
    }
    if (req.method === 'tools/list') return { body: { jsonrpc: '2.0', id: req.id, result: { tools } } };
    return { status: 400, body: { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'nope' } } };
  };
}

export function goodSite(origin: string, challenge: Record<string, unknown> = challengeV2()): Record<string, MockHandler> {
  const header = { 'payment-required': b64(challenge) };
  return {
    [`${origin}/.well-known/x402`]: { body: { x402Version: 2, mcpEndpoint: '/mcp' } },
    [`${origin}/openapi.json`]: {
      body: {
        openapi: '3.1.0',
        info: { title: 'Demo', version: '1.0.0', contact: { email: 'ops@example.com' } },
        paths: {
          '/api/price': { get: { 'x-payment-info': { price: '0.01' }, responses: { '402': { description: 'Payment required' } } } },
          '/health': { get: { security: [], responses: { '200': { description: 'ok' } } } },
        },
      },
    },
    [`${origin}/llms.txt`]: { body: '# Demo\n> docs' },
    [`${origin}/favicon.ico`]: { body: 'ico' },
    [`POST ${origin}/mcp`]: mcpHandler(),
    [`${origin}/api/price`]: { status: 402, headers: header, body: challenge },
  };
}

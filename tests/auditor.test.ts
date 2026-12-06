import { describe, expect, it } from 'vitest';
import { auditEndpoint } from '../src/auditor.js';
import { runAudit } from '../src/actor.js';
import { ChargeTracker, PPE_PRICES_USD } from '../src/charging.js';
import { ssrfViolation } from '../src/ssrf.js';
import { b64, challengeV2, goodSite, makeMockFetch, GOOD_PAY_TO } from '../src/mock.js';

const O = 'https://good.example.com';
const opts = { probePaidRoutes: true, checkMcp: true, timeoutMs: 5000 };
const byId = (r: { checks: { id: string; status: string }[] }, id: string) => r.checks.find((c) => c.id === id);

describe('x402 v2 compliance', () => {
  it('scores a fully compliant site 100 / A', async () => {
    const r = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(goodSite(O)) });
    expect(r.checks.filter((c) => c.status !== 'pass')).toEqual([]);
    expect(r.readinessScore).toBe(100);
    expect(r.grade).toBe('A');
    expect(r.status).toBe('audited');
  });

  it('discovers paid routes from OpenAPI when URL is an origin', async () => {
    const f = makeMockFetch(goodSite(O));
    const r = await auditEndpoint(O, opts, { fetch: f });
    expect(f.calls).toContain(`GET ${O}/api/price`);
    expect(r.readinessScore).toBe(100);
  });

  it('warns on x402 v1 and legacy network names', async () => {
    const v1 = { x402Version: 1, accepts: [{ scheme: 'exact', network: 'base', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: GOOD_PAY_TO }] };
    const r = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(goodSite(O, v1)) });
    expect(byId(r, 'paid.version')?.status).toBe('warn');
    expect(byId(r, 'paid.network')?.status).toBe('warn');
    expect(r.readinessScore).toBeLessThan(100);
    expect(r.readinessScore).toBeGreaterThan(80);
  });

  it('warns when PAYMENT-REQUIRED header is missing (body only)', async () => {
    const routes = goodSite(O);
    routes[`${O}/api/price`] = { status: 402, body: challengeV2() };
    const r = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(routes) });
    const c = byId(r, 'paid.header');
    expect(c?.status).toBe('warn');
    expect((c as any).remediation).toMatch(/PAYMENT-REQUIRED/);
    expect(byId(r, 'paid.version')?.status).toBe('pass');
  });

  it('fails invalid payTo, non-USDC asset warns, and non-402 fails', async () => {
    const bad = challengeV2({ payTo: 'nope', asset: '0xdeadbeef' });
    const r = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(goodSite(O, bad)) });
    expect(byId(r, 'paid.payto')?.status).toBe('fail');
    expect(byId(r, 'paid.asset')?.status).toBe('warn');

    const routes = goodSite(O);
    routes[`${O}/api/price`] = { status: 200, body: { free: true } };
    const r2 = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(routes) });
    expect(byId(r2, 'paid.http-402')?.status).toBe('fail');
  });

  it('accepts Solana CAIP-2 + mint + base58 payTo', async () => {
    const sol = challengeV2({
      network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      payTo: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
    });
    const r = await auditEndpoint(`${O}/api/price`, opts, { fetch: makeMockFetch(goodSite(O, sol)) });
    expect(r.readinessScore).toBe(100);
  });
});

describe('MCP probing', () => {
  it('passes initialize and tools/list', async () => {
    const r = await auditEndpoint(O, opts, { fetch: makeMockFetch(goodSite(O)) });
    expect(byId(r, 'mcp.initialize')?.status).toBe('pass');
    expect(byId(r, 'mcp.tools-list')?.detail).toBe('1 tool(s)');
  });

  it('skips MCP checks when checkMcp is false', async () => {
    const f = makeMockFetch(goodSite(O));
    const r = await auditEndpoint(O, { ...opts, checkMcp: false }, { fetch: f });
    expect(r.checks.some((c) => c.id.startsWith('mcp.'))).toBe(false);
    expect(f.calls.some((c) => c.includes('/mcp'))).toBe(false);
  });

  it('warns when no MCP endpoint exists', async () => {
    const routes = goodSite(O);
    delete routes[`POST ${O}/mcp`];
    const r = await auditEndpoint(O, opts, { fetch: makeMockFetch(routes) });
    expect(byId(r, 'mcp.initialize')?.status).toBe('warn');
  });
});

describe('SSRF protection', () => {
  it.each([
    'http://localhost/x',
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://0.0.0.0/',
  ])('blocks %s', (u) => {
    expect(ssrfViolation(u)).not.toBeNull();
  });

  it('allows public hosts and 172.32.x', () => {
    expect(ssrfViolation('https://example.com/')).toBeNull();
    expect(ssrfViolation('http://172.32.0.1/')).toBeNull();
  });

  it('blocks without any fetch and never charges endpoint-audited', async () => {
    const f = makeMockFetch({});
    const tracker = new ChargeTracker({ charge: async () => undefined });
    const res = await runAudit({ urls: ['http://192.168.0.5/', 'http://localhost:8080'] }, { fetch: f, tracker });
    expect(f.calls).toHaveLength(0);
    expect(res.reports.every((r) => r.status === 'blocked' && r.grade === 'F')).toBe(true);
    expect(tracker.countOf('endpoint-audited')).toBe(0);
    expect(tracker.countOf('manifest-checked')).toBe(0);
    expect(tracker.getTotalChargedUsd()).toBe(PPE_PRICES_USD['actor-start']);
  });

  it('blocks redirects to internal addresses', async () => {
    const f = makeMockFetch({ [`${O}/.well-known/x402`]: { status: 302, headers: { location: 'http://169.254.169.254/' } } });
    await auditEndpoint(O, { ...opts, checkMcp: false, probePaidRoutes: false }, { fetch: f });
    expect(f.calls.some((c) => c.includes('169.254'))).toBe(false);
  });
});

describe('PPE charging', () => {
  it('charges start + manifest + endpoint per audited site', async () => {
    const tracker = new ChargeTracker({ charge: async () => undefined });
    const res = await runAudit({ urls: [`${O}/api/price`] }, { fetch: makeMockFetch(goodSite(O)), tracker });
    expect(tracker.countOf('actor-start')).toBe(1);
    expect(tracker.countOf('manifest-checked')).toBe(1);
    expect(tracker.countOf('endpoint-audited')).toBe(1);
    expect(res.summary.totalChargedUsd).toBe(0.027);
  });

  it('does not charge endpoint-audited on network failure', async () => {
    const tracker = new ChargeTracker({ charge: async () => undefined });
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as any;
    const res = await runAudit({ urls: ['https://down.example.com'] }, { fetch: down, tracker });
    expect(res.reports[0].status).toBe('unreachable');
    expect(tracker.countOf('endpoint-audited')).toBe(0);
    expect(tracker.getTotalChargedUsd()).toBe(0.002);
  });

  it('charges endpoint-audited without manifest-checked when no docs exist', async () => {
    const tracker = new ChargeTracker({ charge: async () => undefined });
    await runAudit({ urls: ['https://bare.example.com'] }, { fetch: makeMockFetch({}), tracker });
    expect(tracker.countOf('manifest-checked')).toBe(0);
    expect(tracker.countOf('endpoint-audited')).toBe(1);
  });

  it('validates input with Zod', async () => {
    const tracker = new ChargeTracker({ charge: async () => undefined });
    await expect(runAudit({ urls: [] }, { fetch: makeMockFetch({}), tracker })).rejects.toThrow();
    await expect(runAudit({ urls: ['ftp://x.com'] }, { fetch: makeMockFetch({}), tracker })).rejects.toThrow();
    expect(tracker.getRecords()).toHaveLength(0);
  });

  it('writes a markdown report', async () => {
    const tracker = new ChargeTracker({ charge: async () => undefined });
    const res = await runAudit({ urls: [O] }, { fetch: makeMockFetch(goodSite(O)), tracker });
    expect(res.report).toContain('# x402 Endpoint Audit Report');
    expect(res.report).toContain('| https://good.example.com |');
    expect(b64({})).toBeTruthy();
  });
});

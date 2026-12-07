import { ssrfViolation } from './ssrf.js';
import type { AuditInput, Check, CheckStatus, EndpointReport, FetchLike, Grade } from './types.js';

export const USDC_ASSETS = new Set(
  [
    '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // Base mainnet
    '0x036CbD53842c5426634e7929541eC2318f3dCF7e', // Base Sepolia
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // Solana mainnet
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', // Solana devnet
  ].map((a) => a.toLowerCase()),
);

export const KNOWN_NETWORKS = new Set([
  'eip155:8453',
  'eip155:84532',
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
]);

const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CAIP2 = /^(eip155:\d+|solana:[A-Za-z0-9]{8,64})$/;
const MAX_BODY = 1_000_000;
const MAX_PAID_ROUTES = 5;
const EXPLICIT_EXTENSION_KEYS = ['erc8021', 'erc-8021', 'builderCode', 'builderCodes', 'builder-code'] as const;
const ERC8021_MARKER_HEX = '80218021802180218021802180218021';

export function extractExtensions(source: unknown, into: Set<string>): void {
  if (!source || typeof source !== 'object') return;
  const obj = source as Record<string, unknown>;

  const ext = obj.extensions;
  if (Array.isArray(ext)) {
    for (const item of ext) {
      if (typeof item === 'string' && item.trim()) {
        into.add(item.trim());
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === 'string' && rec.name.trim()) into.add(rec.name.trim());
        else if (typeof rec.id === 'string' && rec.id.trim()) into.add(rec.id.trim());
      }
    }
  } else if (ext && typeof ext === 'object') {
    for (const [key, val] of Object.entries(ext as Record<string, unknown>)) {
      if (key.trim() && val !== undefined && val !== null && val !== false) {
        into.add(key.trim());
      }
    }
  }

  for (const key of EXPLICIT_EXTENSION_KEYS) {
    const val = obj[key];
    if (val !== undefined && val !== null && val !== false && val !== '') {
      into.add(key);
    }
  }

  if (typeof obj.dataSuffix === 'string' && obj.dataSuffix.toLowerCase().endsWith(ERC8021_MARKER_HEX)) {
    into.add('erc8021');
  }

  if (Array.isArray(obj.accepts)) {
    for (const acc of obj.accepts) {
      extractExtensions(acc, into);
      if (acc && typeof acc === 'object' && (acc as Record<string, unknown>).extra) {
        extractExtensions((acc as Record<string, unknown>).extra, into);
      }
    }
  }
}

export interface AuditDeps {
  fetch: FetchLike;
  /** Returns a rejection reason or null. Defaults to the synchronous hostname/IP guard. */
  guard?: (url: string) => Promise<string | null>;
  now?: () => Date;
}

interface Resp {
  status: number;
  headers: Headers;
  text: string;
  json?: any;
}

type Opts = Pick<AuditInput, 'probePaidRoutes' | 'checkMcp' | 'timeoutMs'>;

export function gradeFor(score: number): Grade {
  return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
}

export function scoreChecks(checks: Check[]): number {
  const total = checks.reduce((a, c) => a + c.weight, 0);
  if (total === 0) return 0;
  const got = checks.reduce((a, c) => a + c.weight * (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0);
  return Math.round((got / total) * 100);
}

const RANK: Record<CheckStatus, number> = { pass: 0, warn: 1, fail: 2 };

function mk(id: string, title: string, status: CheckStatus, weight: number, detail: string, remediation?: string): Check {
  return remediation && status !== 'pass'
    ? { id, title, status, weight, detail, remediation }
    : { id, title, status, weight, detail };
}

function tryJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

class Prober {
  constructor(
    private readonly deps: AuditDeps,
    private readonly timeoutMs: number,
  ) {}
  responses = 0;
  blocked: string | null = null;

  async request(url: string, init: RequestInit = {}): Promise<Resp | null> {
    let current = url;
    for (let hop = 0; hop <= 3; hop++) {
      const guard = this.deps.guard ?? (async (u: string) => ssrfViolation(u));
      const violation = await guard(current);
      if (violation) {
        this.blocked ??= violation;
        return null;
      }
      let res: Response;
      try {
        res = await this.deps.fetch(current, {
          ...init,
          redirect: 'manual',
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: { 'user-agent': 'x402-endpoint-auditor/0.2', ...(init.headers as Record<string, string> | undefined) },
        });
      } catch {
        return null;
      }
      this.responses++;
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, current).toString();
        continue;
      }
      let text = '';
      try {
        text = (await res.text()).slice(0, MAX_BODY);
      } catch {
        /* ignore body errors */
      }
      return { status: res.status, headers: res.headers, text, json: tryJson(text) };
    }
    return null;
  }
}

function analyze402(res: Resp, label: string, extensions: Set<string>): Check[] {
  const out: Check[] = [];
  const is402 = res.status === 402;
  out.push(
    is402
      ? mk('paid.http-402', 'Unpaid request returns HTTP 402', 'pass', 15, `${label} -> 402`)
      : mk('paid.http-402', 'Unpaid request returns HTTP 402', 'fail', 15, `${label} -> ${res.status}`, 'Return HTTP 402 Payment Required for unpaid requests to paid routes.'),
  );

  const hdr = res.headers.get('payment-required');
  let hdrPayload: any;
  if (hdr) {
    try {
      hdrPayload = JSON.parse(Buffer.from(hdr, 'base64').toString('utf8'));
    } catch {
      hdrPayload = undefined;
    }
  }
  if (hdrPayload) out.push(mk('paid.header', 'PAYMENT-REQUIRED header is valid Base64 JSON', 'pass', 8, label));
  else if (hdr) out.push(mk('paid.header', 'PAYMENT-REQUIRED header is valid Base64 JSON', 'fail', 8, `${label}: header present but not Base64 JSON`, 'Base64-encode the JSON payment requirements into the PAYMENT-REQUIRED header.'));
  else out.push(mk('paid.header', 'PAYMENT-REQUIRED header is valid Base64 JSON', 'warn', 8, `${label}: header missing`, 'x402 v2 clients read the Base64 PAYMENT-REQUIRED response header; add it (body-only challenges are v1 style).'));

  extractExtensions(hdrPayload, extensions);
  if (res.json && typeof res.json === 'object') extractExtensions(res.json, extensions);

  const payload = hdrPayload ?? (res.json && typeof res.json === 'object' ? res.json : undefined);
  const accepts: any[] = Array.isArray(payload?.accepts) ? payload.accepts : [];
  const noPayload = (id: string, title: string, w: number) =>
    mk(id, title, 'fail', w, `${label}: no parseable payment requirements`, 'Expose x402 payment requirements ({x402Version, accepts[]}) in the 402 response.');

  if (!payload) {
    out.push(
      noPayload('paid.version', 'x402Version is 2', 10),
      noPayload('paid.network', 'Network uses CAIP-2 identifiers', 8),
      noPayload('paid.asset', 'Asset is official USDC', 8),
      noPayload('paid.payto', 'payTo is a valid address', 8),
    );
    return out;
  }

  const v = payload.x402Version;
  out.push(
    v === 2
      ? mk('paid.version', 'x402Version is 2', 'pass', 10, label)
      : v === 1
        ? mk('paid.version', 'x402Version is 2', 'warn', 10, `${label}: x402Version 1 (legacy)`, 'Upgrade to x402 v2 (CAIP-2 networks, PAYMENT-REQUIRED header).')
        : mk('paid.version', 'x402Version is 2', 'fail', 10, `${label}: x402Version missing or unknown (${String(v)})`, 'Set x402Version: 2 in the payment requirements.'),
  );

  const nets = accepts.map((a) => String(a?.network ?? ''));
  const badNets = nets.filter((n) => !CAIP2.test(n));
  const legacy = badNets.filter((n) => ['base', 'base-sepolia', 'solana', 'solana-devnet'].includes(n));
  out.push(
    accepts.length === 0
      ? mk('paid.network', 'Network uses CAIP-2 identifiers', 'fail', 8, `${label}: accepts[] empty`, 'List at least one accepted payment option in accepts[].')
      : badNets.length === 0
        ? nets.every((n) => KNOWN_NETWORKS.has(n))
          ? mk('paid.network', 'Network uses CAIP-2 identifiers', 'pass', 8, `${label}: ${nets.join(', ')}`)
          : mk('paid.network', 'Network uses CAIP-2 identifiers', 'warn', 8, `${label}: unrecognised CAIP-2 network in ${nets.join(', ')}`, 'Use eip155:8453 (Base) or solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp (Solana mainnet).')
        : mk('paid.network', 'Network uses CAIP-2 identifiers', legacy.length === badNets.length ? 'warn' : 'fail', 8, `${label}: non-CAIP-2 network ${badNets.join(', ')}`, 'Replace legacy network names with CAIP-2 identifiers such as eip155:8453.'),
  );

  const assets = accepts.map((a) => String(a?.asset ?? ''));
  out.push(
    accepts.length && assets.every((a) => USDC_ASSETS.has(a.toLowerCase()))
      ? mk('paid.asset', 'Asset is official USDC', 'pass', 8, label)
      : mk('paid.asset', 'Asset is official USDC', assets.some((a) => !a) || !accepts.length ? 'fail' : 'warn', 8, `${label}: asset ${assets.join(', ') || 'missing'}`, 'Use the official Circle USDC contract/mint for the chosen network.'),
  );

  const payTos = accepts.map((a) => String(a?.payTo ?? ''));
  out.push(
    accepts.length && payTos.every((p) => EVM_ADDR.test(p) || SOL_ADDR.test(p))
      ? mk('paid.payto', 'payTo is a valid address', 'pass', 8, label)
      : mk('paid.payto', 'payTo is a valid address', 'fail', 8, `${label}: invalid payTo ${payTos.join(', ') || 'missing'}`, 'Set payTo to a valid 0x EVM address or base58 Solana address.'),
  );
  return out;
}

function mergeChecks(all: Check[]): Check[] {
  const map = new Map<string, Check>();
  for (const c of all) {
    const prev = map.get(c.id);
    if (!prev) {
      map.set(c.id, { ...c });
      continue;
    }
    const worst = RANK[c.status] > RANK[prev.status] ? c : prev;
    map.set(c.id, { ...worst, detail: `${prev.detail}; ${c.detail}` });
  }
  return [...map.values()];
}

function parseSseOrJson(r: Resp): any {
  if (r.json !== undefined) return r.json;
  const line = r.text.split('\n').find((l) => l.startsWith('data:'));
  return line ? tryJson(line.slice(5).trim()) : undefined;
}

export async function auditEndpoint(url: string, opts: Opts, deps: AuditDeps): Promise<EndpointReport> {
  const now = deps.now ?? (() => new Date());
  let origin = '';
  const base = (): Pick<EndpointReport, 'url' | 'origin' | 'auditedAt'> => ({ url, origin, auditedAt: now().toISOString() });
  const guard = deps.guard ?? (async (u: string) => ssrfViolation(u));

  const pre = await guard(url);
  try {
    origin = new URL(url).origin;
  } catch {
    /* handled below */
  }
  if (pre || !origin) {
    return {
      ...base(),
      status: 'blocked',
      readinessScore: 0,
      grade: 'F',
      checks: [mk('security.ssrf', 'Target is a public address', 'fail', 1, pre ?? 'Invalid URL', 'Only public http/https hosts can be audited.')],
      manifestFound: false,
      extensionsDetected: [],
      charged: { manifestChecked: false, endpointAudited: false },
    };
  }

  const p = new Prober(deps, opts.timeoutMs);
  const checks: Check[] = [];
  const extensions = new Set<string>();
  let parsedDoc = false;

  // Discovery
  const [manifestRes, openapiRes, llmsRes, favRes] = await Promise.all([
    p.request(`${origin}/.well-known/x402`, { headers: { accept: 'application/json' } }),
    p.request(`${origin}/openapi.json`, { headers: { accept: 'application/json' } }),
    p.request(`${origin}/llms.txt`),
    p.request(`${origin}/favicon.ico`),
  ]);

  const manifest = manifestRes?.status === 200 && manifestRes.json && typeof manifestRes.json === 'object' ? manifestRes.json : undefined;
  const openapi = openapiRes?.status === 200 && openapiRes.json?.openapi && openapiRes.json?.paths ? openapiRes.json : undefined;
  if (manifest || openapi) parsedDoc = true;
  if (manifest) extractExtensions(manifest, extensions);

  checks.push(
    manifest
      ? mk('discovery.x402-manifest', '/.well-known/x402 manifest', 'pass', 10, 'Found and parsed')
      : mk('discovery.x402-manifest', '/.well-known/x402 manifest', 'warn', 10, `Not found (${manifestRes?.status ?? 'no response'})`, 'Publish /.well-known/x402 listing your paid resources.'),
    openapi
      ? mk('discovery.openapi', '/openapi.json discovery document', 'pass', 10, 'Found and parsed')
      : mk('discovery.openapi', '/openapi.json discovery document', 'warn', 10, `Not found (${openapiRes?.status ?? 'no response'})`, 'Serve an OpenAPI 3 document with x-payment-info on paid operations.'),
    llmsRes?.status === 200 && llmsRes.text.trim()
      ? mk('discovery.llms-txt', '/llms.txt', 'pass', 5, 'Found')
      : mk('discovery.llms-txt', '/llms.txt', 'warn', 5, `Not found (${llmsRes?.status ?? 'no response'})`, 'Add /llms.txt so agents can discover your docs.'),
    favRes?.status === 200
      ? mk('discovery.favicon', '/favicon.ico', 'pass', 3, 'Found')
      : mk('discovery.favicon', '/favicon.ico', 'warn', 3, `Not found (${favRes?.status ?? 'no response'})`, 'Serve /favicon.ico for directory listings.'),
  );

  // OpenAPI analysis
  const paidRoutes: { method: string; path: string }[] = [];
  if (openapi) {
    const email = openapi.info?.contact?.email;
    checks.push(
      typeof email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
        ? mk('openapi.contact', 'OpenAPI info.contact.email', 'pass', 5, 'Present')
        : mk('openapi.contact', 'OpenAPI info.contact.email', 'warn', 5, 'Missing or invalid', 'Add info.contact.email so directories can reach the operator.'),
    );
    const freeOps: { path: string; ok: boolean }[] = [];
    for (const [path, item] of Object.entries<any>(openapi.paths ?? {})) {
      for (const [method, op] of Object.entries<any>(item ?? {})) {
        if (!['get', 'post', 'put', 'delete', 'patch'].includes(method) || !op || typeof op !== 'object') continue;
        if (op['x-payment-info']) {
          paidRoutes.push({ method: method.toUpperCase(), path });
          extractExtensions(op['x-payment-info'], extensions);
        } else freeOps.push({ path, ok: Array.isArray(op.security) && op.security.length === 0 });
      }
    }
    if (freeOps.length) {
      const bad = freeOps.filter((f) => !f.ok);
      checks.push(
        bad.length === 0
          ? mk('openapi.free-security', 'Free routes declare security: []', 'pass', 5, `${freeOps.length} free route(s)`)
          : mk('openapi.free-security', 'Free routes declare security: []', 'warn', 5, `Missing on ${bad.map((b) => b.path).join(', ')}`, 'Add "security": [] to free operations so clients do not attempt payment/auth.'),
      );
    }
  }

  // MCP
  if (opts.checkMcp) {
    const mcpRaw = typeof manifest?.mcpEndpoint === 'string' ? manifest.mcpEndpoint : '/mcp';
    let mcpUrl = `${origin}/mcp`;
    try {
      mcpUrl = new URL(mcpRaw, origin).toString();
    } catch {
      /* keep default */
    }
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const init = await p.request(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x402-endpoint-auditor', version: '0.2.0' } } }),
    });
    const initBody = init ? parseSseOrJson(init) : undefined;
    const initOk = !!init && init.status === 200 && !!initBody?.result;
    checks.push(
      initOk
        ? mk('mcp.initialize', 'MCP initialize', 'pass', 10, mcpUrl)
        : mk('mcp.initialize', 'MCP initialize', init && [404, 405].includes(init.status) ? 'warn' : 'fail', 10, `${mcpUrl}: ${init ? `HTTP ${init.status}` : 'no response'}`, 'Expose a Streamable HTTP MCP endpoint that answers JSON-RPC initialize.'),
    );
    if (initOk) {
      parsedDoc = true;
      const sid = init!.headers.get('mcp-session-id');
      if (sid) headers['mcp-session-id'] = sid;
      const tl = await p.request(mcpUrl, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
      const tools = tl ? parseSseOrJson(tl)?.result?.tools : undefined;
      checks.push(
        Array.isArray(tools) && tools.length > 0
          ? mk('mcp.tools-list', 'MCP tools/list', 'pass', 10, `${tools.length} tool(s)`)
          : Array.isArray(tools)
            ? mk('mcp.tools-list', 'MCP tools/list', 'warn', 10, 'Zero tools listed', 'Register at least one tool.')
            : mk('mcp.tools-list', 'MCP tools/list', 'fail', 10, `${tl ? `HTTP ${tl.status}` : 'no response'} without tools array`, 'Implement tools/list returning {result:{tools:[...]}}.'),
      );
    } else {
      checks.push(mk('mcp.tools-list', 'MCP tools/list', 'fail', 10, 'Skipped: initialize failed', 'Fix MCP initialize first.'));
    }
  }

  // Paid route probing (no payment is ever sent)
  if (opts.probePaidRoutes) {
    const targets: { method: string; url: string; label: string }[] = [];
    const path = new URL(url).pathname;
    if (path !== '/' && path !== '') targets.push({ method: 'GET', url, label: `GET ${path}` });
    for (const r of paidRoutes) {
      if (targets.length >= MAX_PAID_ROUTES) break;
      const u = `${origin}${r.path}`;
      if (!targets.some((t) => t.url === u && t.method === r.method)) targets.push({ method: r.method, url: u, label: `${r.method} ${r.path}` });
    }
    if (targets.length === 0) {
      checks.push(mk('paid.discovered', 'Paid route discovered', 'warn', 15, 'No paid route found (no x-payment-info in OpenAPI and URL is an origin)', 'Declare x-payment-info on paid OpenAPI operations or pass a paid route URL.'));
    } else {
      const frag: Check[] = [];
      for (const t of targets) {
        const hasBody = !['GET', 'DELETE'].includes(t.method);
        const res = await p.request(t.url, {
          method: t.method,
          headers: { accept: 'application/json', ...(hasBody ? { 'content-type': 'application/json' } : {}) },
          body: hasBody ? '{}' : undefined,
        });
        if (!res) {
          frag.push(mk('paid.http-402', 'Unpaid request returns HTTP 402', 'fail', 15, `${t.label}: no response`, 'Ensure the paid route is reachable.'));
          continue;
        }
        frag.push(...analyze402(res, t.label, extensions));
      }
      checks.push(...mergeChecks(frag));
    }
  }

  if (p.responses === 0) {
    return {
      ...base(),
      status: p.blocked ? 'blocked' : 'unreachable',
      readinessScore: 0,
      grade: 'F',
      checks: [mk(p.blocked ? 'security.ssrf' : 'network.reachable', p.blocked ? 'Target is a public address' : 'Origin is reachable', 'fail', 1, p.blocked ?? 'No HTTP response from origin', 'Verify the URL is publicly reachable.')],
      manifestFound: false,
      extensionsDetected: [],
      charged: { manifestChecked: false, endpointAudited: false },
    };
  }

  const score = scoreChecks(checks);
  return {
    ...base(),
    status: 'audited',
    readinessScore: score,
    grade: gradeFor(score),
    checks,
    manifestFound: parsedDoc,
    extensionsDetected: [...extensions],
    charged: { manifestChecked: parsedDoc, endpointAudited: true },
  };
}

export function renderReport(reports: EndpointReport[], totalUsd?: number): string {
  const icon = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' } as const;
  const lines = ['# x402 Endpoint Audit Report', '', `Endpoints: ${reports.length}`];
  if (totalUsd !== undefined) lines.push(`Total PPE charges: $${totalUsd.toFixed(3)}`);
  lines.push('', '| URL | Status | Score | Grade |', '|---|---|---|---|');
  for (const r of reports) lines.push(`| ${r.url} | ${r.status} | ${r.readinessScore} | ${r.grade} |`);
  for (const r of reports) {
    lines.push('', `## ${r.url}`, '', `Status: ${r.status} · Score: ${r.readinessScore}/100 · Grade: ${r.grade}`);
    if (r.extensionsDetected.length > 0) {
      lines.push(`Extensions detected: ${r.extensionsDetected.join(', ')}`);
    }
    lines.push('');
    for (const c of r.checks) {
      lines.push(`- **${icon[c.status]}** ${c.title} — ${c.detail}`);
      if (c.remediation) lines.push(`  - Fix: ${c.remediation}`);
    }
  }
  return lines.join('\n') + '\n';
}

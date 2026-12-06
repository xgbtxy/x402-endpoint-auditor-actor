import { auditEndpoint, renderReport, type AuditDeps } from './auditor.js';
import { ChargeTracker } from './charging.js';
import { InputSchema, type EndpointReport } from './types.js';

export interface RunResult {
  reports: EndpointReport[];
  report: string;
  summary: Record<string, unknown>;
}

export interface RunDeps extends AuditDeps {
  tracker: ChargeTracker;
}

export async function runAudit(rawInput: unknown, deps: RunDeps): Promise<RunResult> {
  const input = InputSchema.parse(rawInput);
  const { tracker } = deps;
  await tracker.safeCharge('actor-start');

  const reports: EndpointReport[] = [];
  for (const url of input.urls) {
    const r = await auditEndpoint(url, input, deps);
    // Charge only for real, completed audits: SSRF-blocked / unreachable never bill.
    if (r.status === 'audited') {
      if (r.charged.manifestChecked) await tracker.safeCharge('manifest-checked');
      await tracker.safeCharge('endpoint-audited');
    }
    reports.push(r);
  }

  const totalUsd = tracker.getTotalChargedUsd();
  return {
    reports,
    report: renderReport(reports, totalUsd),
    summary: {
      urlsRequested: input.urls.length,
      audited: reports.filter((r) => r.status === 'audited').length,
      blocked: reports.filter((r) => r.status === 'blocked').length,
      unreachable: reports.filter((r) => r.status === 'unreachable').length,
      charges: tracker.getRecords(),
      totalChargedUsd: totalUsd,
    },
  };
}

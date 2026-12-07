import { auditEndpoint, renderReport, type AuditDeps } from './auditor.js';
import { ChargeTracker, PPE_PRICES_USD } from './charging.js';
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
  const cap = input.maxTotalChargeUsd !== undefined && input.maxTotalChargeUsd > 0 ? input.maxTotalChargeUsd : undefined;
  const wouldExceedCap = (nextPriceUsd: number): boolean =>
    cap !== undefined && Number((tracker.getTotalChargedUsd() + nextPriceUsd).toFixed(6)) > cap;

  const reports: EndpointReport[] = [];
  let budgetCapReached = false;

  if (wouldExceedCap(PPE_PRICES_USD['actor-start'])) {
    budgetCapReached = true;
  } else {
    await tracker.safeCharge('actor-start');

    for (const url of input.urls) {
      if (wouldExceedCap(PPE_PRICES_USD['endpoint-audited'])) {
        budgetCapReached = true;
        break;
      }
      const r = await auditEndpoint(url, input, deps);
      // Charge only for real, completed audits: SSRF-blocked / unreachable never bill.
      if (r.status === 'audited') {
        if (
          r.charged.manifestChecked &&
          !wouldExceedCap(PPE_PRICES_USD['manifest-checked'] + PPE_PRICES_USD['endpoint-audited'])
        ) {
          await tracker.safeCharge('manifest-checked');
        } else if (r.charged.manifestChecked) {
          r.charged.manifestChecked = false;
          budgetCapReached = true;
        }
        await tracker.safeCharge('endpoint-audited');
      }
      reports.push(r);
    }
  }

  const totalUsd = tracker.getTotalChargedUsd();
  const skippedDueToBudget = input.urls.length - reports.length;
  return {
    reports,
    report: renderReport(reports, totalUsd),
    summary: {
      urlsRequested: input.urls.length,
      audited: reports.filter((r) => r.status === 'audited').length,
      blocked: reports.filter((r) => r.status === 'blocked').length,
      unreachable: reports.filter((r) => r.status === 'unreachable').length,
      ...(cap !== undefined
        ? {
            maxTotalChargeUsd: cap,
            budgetCapReached,
            skippedDueToBudget,
          }
        : {}),
      charges: tracker.getRecords(),
      totalChargedUsd: totalUsd,
    },
  };
}

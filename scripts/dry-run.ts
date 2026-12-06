import { runAudit } from '../src/actor.js';
import { ChargeTracker } from '../src/charging.js';
import { challengeV2, goodSite, makeMockFetch } from '../src/mock.js';

const good = 'https://good.example.com';
const legacy = 'https://legacy.example.com';
const v1 = { x402Version: 1, accepts: [{ scheme: 'exact', network: 'base', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: '0x1111111111111111111111111111111111111111' }] };
const routes = { ...goodSite(good, challengeV2()), ...goodSite(legacy, v1) };
delete routes[`${legacy}/llms.txt`];

const tracker = new ChargeTracker({ charge: async () => undefined });
const { reports, report, summary } = await runAudit(
  { urls: [good, legacy, 'http://127.0.0.1:8080/admin'] },
  { fetch: makeMockFetch(routes), tracker },
);

for (const r of reports) console.log(`${r.grade} ${String(r.readinessScore).padStart(3)}  ${r.status.padEnd(8)} ${r.url}`);
console.log(JSON.stringify(summary, null, 2));
console.log(report.split('\n').slice(0, 12).join('\n'));

if (reports[0].readinessScore !== 100 || reports[2].status !== 'blocked' || tracker.countOf('endpoint-audited') !== 2) {
  throw new Error('dry-run assertions failed');
}
console.log('DRY-RUN OK');

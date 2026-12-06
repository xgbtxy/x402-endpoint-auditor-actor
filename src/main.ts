import { Actor, log } from 'apify';
import { runAudit } from './actor.js';
import { ChargeTracker } from './charging.js';
import { ssrfViolationDns } from './ssrf.js';

await Actor.init();

try {
  const input = await Actor.getInput();
  if (!input) throw new Error('Actor input is missing. Provide { "urls": ["https://..."] }.');
  const { reports, report, summary } = await runAudit(input, {
    fetch: (url, init) => fetch(url, init),
    guard: ssrfViolationDns,
    tracker: new ChargeTracker(),
  });
  await Actor.pushData(reports);
  await Actor.setValue('AUDIT_REPORT.md', report, { contentType: 'text/markdown' });
  await Actor.setValue('OUTPUT', summary);
  log.info('Audit run completed', summary);
} finally {
  await Actor.exit();
}

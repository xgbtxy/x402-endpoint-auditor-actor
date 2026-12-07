import { Actor, log } from 'apify';
import { runAudit } from './actor.js';
import { ChargeTracker } from './charging.js';
import { ssrfViolationDns } from './ssrf.js';
import { startStandbyServer } from './standby.js';

await Actor.init();

const isStandby =
  process.env.APIFY_META_ORIGIN === 'STANDBY' ||
  Actor.config.get('metaOrigin') === 'STANDBY';

if (isStandby) {
  const handle = await startStandbyServer({
    fetch: (url, init) => fetch(url, init),
    guard: ssrfViolationDns,
  });
  log.info('Standby Streamable HTTP MCP server listening', {
    port: handle.port,
    mcpPath: '/mcp',
  });

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      log.info(`Received ${signal}, closing Standby MCP server`);
      void handle.close().finally(() => resolve());
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  });

  await Actor.exit();
} else {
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
}

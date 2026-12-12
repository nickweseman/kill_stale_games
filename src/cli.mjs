import { formatRunReport, runCheck } from './runner.mjs';

function parseArgs(argv) {
  let dryRun = false;
  let source = 'scheduled';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run' || arg === '-n') {
      dryRun = true;
    } else if (arg === '--source' && argv[i + 1]) {
      source = argv[++i];
    }
  }
  return { dryRun, source };
}

try {
  const { dryRun, source } = parseArgs(process.argv.slice(2));
  const result = runCheck({ dryRun, source });
  console.log(formatRunReport(result));

  if (result.runMeta.failedKillCount > 0) {
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`[${new Date().toISOString()}] FATAL: ${err.stack || err.message}`);
  process.exitCode = 1;
}

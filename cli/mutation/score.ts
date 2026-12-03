// Scores a Stryker JSON report for the diff-scoped mutation gate (plan R10, Q32).
// Usage: bun cli/mutation/score.ts <report.json> <threshold-percent>
// Exit 0: pass. Exit 1: score below the threshold.
// Exit 2: the report is missing, unreadable or has a status this gate does not know.
// Every mutant on the changed lines counts. Detected: Killed, Timeout. Undetected: Survived,
// NoCoverage, Ignored, CompileError, RuntimeError (Q32: a no-coverage mutant counts as survived;
// coordinator 2026-12-03: an ignored or errored mutant on a changed line counts against the score,
// so a `// Stryker disable` comment cannot lift it).
import { readFileSync } from 'node:fs';

type Mutant = {
  status: string;
  mutatorName?: string;
  replacement?: string;
  location?: { start?: { line?: number; column?: number } };
};
type Report = { files?: Record<string, { mutants?: Mutant[] }> };

const DETECTED = new Set(['Killed', 'Timeout']);
const UNDETECTED = new Set(['Survived', 'NoCoverage', 'Ignored', 'CompileError', 'RuntimeError']);

function fail(code: number, message: string): never {
  console.log(message);
  process.exit(code);
}

const [reportPath, thresholdArg] = process.argv.slice(2);
if (!reportPath || !thresholdArg) fail(2, 'usage: bun score.ts <report.json> <threshold-percent>');
const threshold = Number(thresholdArg);
if (!Number.isFinite(threshold)) fail(2, `mutation gate: threshold is not a number: ${thresholdArg}`);

let report: Report;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
} catch (error) {
  fail(2, `mutation gate: FAIL: runner failure: no readable report at ${reportPath} (${(error as Error).message})`);
}
if (!report || typeof report.files !== 'object' || report.files === null) {
  fail(2, 'mutation gate: FAIL: runner failure: the report has no "files" object');
}

const counts: Record<string, number> = {};
const undetected: string[] = [];
for (const [path, entry] of Object.entries(report.files).sort(([a], [b]) => a.localeCompare(b))) {
  for (const mutant of entry.mutants ?? []) {
    const status = mutant.status;
    if (!DETECTED.has(status) && !UNDETECTED.has(status)) {
      fail(2, `mutation gate: FAIL: runner failure: unknown mutant status "${status}" in ${path}`);
    }
    counts[status] = (counts[status] ?? 0) + 1;
    if (UNDETECTED.has(status)) {
      const line = mutant.location?.start?.line ?? 0;
      const column = mutant.location?.start?.column ?? 0;
      undetected.push(`  ${status}: ${path}:${line}:${column} ${mutant.mutatorName ?? '?'} -> ${JSON.stringify(mutant.replacement ?? '')}`);
    }
  }
}

const sum = (names: Set<string>) => [...names].reduce((total, name) => total + (counts[name] ?? 0), 0);
const detected = sum(DETECTED);
const missed = sum(UNDETECTED);
const valid = detected + missed;
const summary = [...DETECTED, ...UNDETECTED].map((name) => `${name} ${counts[name] ?? 0}`).join(', ');
console.log(`mutation gate: ${summary}`);
for (const line of undetected) console.log(line);

if (valid === 0) {
  console.log('mutation gate: PASS: no mutant in the changed lines');
  process.exit(0);
}
const score = (detected / valid) * 100;
const shown = score.toFixed(2);
if (score < threshold) {
  fail(1, `mutation gate: FAIL: diff mutation score ${shown}% (${detected} of ${valid} detected) is below ${threshold}%`);
}
console.log(`mutation gate: PASS: diff mutation score ${shown}% (${detected} of ${valid} detected), threshold ${threshold}%`);

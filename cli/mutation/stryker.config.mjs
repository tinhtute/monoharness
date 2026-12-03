// @ts-check
// Stryker config for the diff-scoped mutation gate. scripts/ci/mutation-gate.sh runs Stryker
// in a `git archive` copy of the repository and passes --mutate with the changed line ranges.
// coverageAnalysis 'off': the tests spawn the CLI in child processes, so per-test coverage is
// blind (plan Q7); every mutant runs the whole suite, and none is NoCoverage.
const report = process.env.MUTATION_GATE_REPORT;
const tempDir = process.env.MUTATION_GATE_TEMP_DIR;
if (!report || !tempDir) {
  throw new Error('run Stryker through scripts/ci/mutation-gate.sh: MUTATION_GATE_REPORT and MUTATION_GATE_TEMP_DIR are unset');
}

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  appendPlugins: ['@hughescr/stryker-bun-runner'],
  testRunner: 'bun',
  coverageAnalysis: 'off',
  reporters: ['clear-text', 'json'],
  jsonReporter: { fileName: report },
  tempDirName: tempDir,
  cleanTempDir: 'always',
  ignorePatterns: ['/cli/mutation', '/cli/dist'],
  // Every test file under cli/, as `cd cli && bun test` finds them.
  bun: { testFiles: ['cli'] },
  incremental: false,
  // The gate scores the JSON report itself (mutation/score.ts); Stryker's own break stays off
  // so that its exit code means only "the run itself failed".
  thresholds: { high: 80, low: 60, break: null },
};

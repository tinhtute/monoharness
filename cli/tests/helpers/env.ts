// A parent git process (a pre-commit hook sets GIT_INDEX_FILE) exports GIT_* variables
// that would point fixture git calls at the host repository; children get none of them.
export function testEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return { ...env, ...extra }
}

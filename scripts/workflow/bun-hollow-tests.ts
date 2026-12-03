#!/usr/bin/env bun
// R7 HOLLOW-PROOF for Bun tests (scripts/install-git-hooks.sh calls this).
//
// A test()/it() call (also .only/.skip/.if/.skipIf/.each/.failing/.concurrent/
// .serial, but never a chain holding .todo) is hollow unless its inline
// callback holds one of:
//   expect(x).<matcher>(...)   optionally through .not / .resolves / .rejects
//   expect.assertions(n)       n a numeric literal >= 1
//   expect.hasAssertions()
// A bare expect(x), an uncalled expect(x).toBe, a helper call, or a callback
// passed by name does not count. Files are parsed with the TypeScript compiler:
// the classic API (typescript <= 6, createSourceFile) when the package exports
// it, else the TypeScript 7 API under typescript/unstable/* (its sync client
// needs Node's stdout._handle and fails under Bun 1.4, so the async one).
//
// Usage:
//   bun bun-hollow-tests.ts [--ts-root <dir>] --range <base> <head>
//       test files changed in <base>..<head> (<head> ":" = the index); a hollow
//       test is reported only when its call text (whitespace-normalised) is
//       absent from the <base> blob, so a pre-existing hollow test is not blamed
//   bun bun-hollow-tests.ts [--ts-root <dir>] <file>...
//       every test in the files counts as added
// <dir> holds node_modules/typescript; default: cli/ of this checkout, then
// cli/ of the main worktree. Exit 0 = none hollow, 1 = hollow found, 2 = could
// not check (the hook fails closed).
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const TEST_FILE = /(^|\/)[^/]+[._](test|spec)\.[cm]?[jt]sx?$/;
const MODIFIERS = new Set(["only", "skip", "if", "skipIf", "todo", "todoIf", "each", "failing", "concurrent", "serial"]);
const EXPECT_CHAIN = new Set(["not", "resolves", "rejects"]);

type Source = { label: string; text: string };
type Found = { line: number; name: string; key: string; hollow: string | null };

function die(msg: string): never {
  console.error("bun-hollow-tests: " + msg);
  process.exit(2);
}

function git(args: string[], allowFail = false): string | null {
  const r = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) {
    if (allowFail) return null;
    die("git " + args.join(" ") + " failed: " + r.stderr.toString().trim());
  }
  return r.stdout.toString();
}

function tsRoots(explicit: string | undefined): string[] {
  if (explicit) return [resolve(explicit)];
  const roots: string[] = [];
  const top = git(["rev-parse", "--show-toplevel"], true)?.trim();
  if (top) roots.push(join(top, "cli"));
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], true)?.trim();
  if (common) roots.push(join(dirname(common), "cli"));
  return roots;
}

// Skip whitespace and comments: TypeScript's node.pos includes leading trivia.
function skipTrivia(text: string, pos: number): number {
  for (;;) {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
    if (text.startsWith("//", pos)) {
      const nl = text.indexOf("\n", pos);
      pos = nl < 0 ? text.length : nl + 1;
    } else if (text.startsWith("/*", pos)) {
      const end = text.indexOf("*/", pos + 2);
      pos = end < 0 ? text.length : end + 2;
    } else return pos;
  }
}

function analyze(sf: any, text: string, SK: any): Found[] {
  const found: Found[] = [];
  const each = (node: any, fn: (n: any) => void) => node.forEachChild((c: any) => { fn(c); return undefined; });
  const start = (n: any) => skipTrivia(text, n.pos);
  const lineOf = (pos: number) => text.slice(0, pos).split("\n").length;

  // test / it / test.skip / test.each(t) / test.if(c) -> modifier names, or null.
  function testChain(expr: any): string[] | null {
    if (expr.kind === SK.Identifier) return expr.text === "test" || expr.text === "it" ? [] : null;
    if (expr.kind === SK.PropertyAccessExpression) {
      const inner = testChain(expr.expression);
      const name = expr.name?.text;
      return inner && MODIFIERS.has(name) ? [...inner, name] : null;
    }
    if (expr.kind === SK.CallExpression || expr.kind === SK.TaggedTemplateExpression) {
      // test.each(table)(...), test.if(c)(...), test.each`table`(...)
      const inner = testChain(expr.kind === SK.CallExpression ? expr.expression : expr.tag);
      return inner && inner.length > 0 ? inner : null;
    }
    return null;
  }

  function isExpectCall(n: any): boolean {
    return n.kind === SK.CallExpression && n.expression.kind === SK.Identifier && n.expression.text === "expect";
  }

  function isAssertion(call: any): boolean {
    const callee = call.expression;
    if (callee.kind !== SK.PropertyAccessExpression) return false;
    const name = callee.name?.text;
    if (callee.expression.kind === SK.Identifier && callee.expression.text === "expect") {
      if (name === "hasAssertions") return true;
      if (name === "assertions") {
        const a = call.arguments?.[0];
        return !!a && a.kind === SK.NumericLiteral && Number(a.text) >= 1;
      }
      return false;
    }
    if (EXPECT_CHAIN.has(name)) return false;
    let inner = callee.expression;
    while (inner.kind === SK.PropertyAccessExpression && EXPECT_CHAIN.has(inner.name?.text)) inner = inner.expression;
    return isExpectCall(inner);
  }

  function holdsAssertion(node: any): boolean {
    let hit = false;
    const visit = (n: any) => {
      if (hit) return;
      if (n.kind === SK.CallExpression && isAssertion(n)) { hit = true; return; }
      each(n, visit);
    };
    visit(node);
    return hit;
  }

  function visit(node: any) {
    if (node.kind === SK.CallExpression) {
      const chain = testChain(node.expression);
      if (chain) {
        const args: any[] = Array.from(node.arguments ?? []);
        if (!chain.includes("todo")) {
          const s = start(node);
          const fn = args.find((a) => a.kind === SK.ArrowFunction || a.kind === SK.FunctionExpression);
          let hollow: string | null = null;
          if (!fn) hollow = "no inline callback";
          else if (!holdsAssertion(fn.body)) hollow = "callback holds no expect(...).<matcher>(), expect.assertions(n>=1) or expect.hasAssertions()";
          found.push({
            line: lineOf(s),
            name: args[0] ? text.slice(start(args[0]), args[0].end) : "(unnamed)",
            key: text.slice(s, node.end).replace(/\s+/g, " "),
            hollow,
          });
        }
        // The callee chain is this test call itself; only the arguments may hold more tests.
        for (const a of args) visit(a);
        return;
      }
    }
    each(node, visit);
  }
  visit(sf);
  return found;
}

async function parseAll(sources: Source[], roots: string[]): Promise<{ results: Found[][]; via: string }> {
  let root: string | undefined;
  let mod: any;
  for (const r of roots) {
    try {
      // Only <root>/node_modules counts: Bun would otherwise auto-install or
      // fall back to its global cache and parse with an unpinned version.
      // Bun resolves symlinks, so compare against the real node_modules path.
      const entry = Bun.resolveSync("typescript", r);
      if (!entry.startsWith(realpathSync(join(r, "node_modules")) + "/")) continue;
      mod = await import(entry);
      root = r;
      break;
    } catch {}
  }
  if (!root) die("typescript not found under " + roots.map((r) => join(r, "node_modules")).join(", ") + " (run: cd cli && bun install)");
  const ts = mod.default ?? mod;
  if (typeof ts.createSourceFile === "function") {
    const results = sources.map((s) => {
      const kind = /x$/.test(s.label) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(s.label) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
      const sf = ts.createSourceFile(s.label, s.text, ts.ScriptTarget.Latest, true, kind);
      return analyze(sf, s.text, ts.SyntaxKind);
    });
    return { results, via: "typescript " + ts.version + " (classic API)" };
  }
  let api: any, ast: any;
  try {
    api = await import(Bun.resolveSync("typescript/unstable/async", root));
    ast = await import(Bun.resolveSync("typescript/unstable/ast", root));
  } catch (e) {
    die("typescript at " + root + " has neither createSourceFile nor typescript/unstable/async: " + e);
  }
  const dir = mkdtempSync(join(tmpdir(), "bun-hollow-"));
  try {
    const names = sources.map((s, i) => "f" + i + (s.label.match(/\.[cm]?[jt]sx?$/)?.[0] ?? ".ts"));
    sources.forEach((s, i) => writeFileSync(join(dir, names[i]), s.text));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: { noLib: true, noResolve: true, types: [], allowJs: true, jsx: "preserve" },
      files: names,
    }));
    const client = new api.API({ cwd: dir });
    try {
      const snap = await client.updateSnapshot({ openProjects: [join(dir, "tsconfig.json")] });
      const program = snap.getProjects()[0]?.program;
      if (!program) die("typescript unstable API opened no project");
      const results: Found[][] = [];
      for (let i = 0; i < sources.length; i++) {
        const sf = await program.getSourceFile(join(dir, names[i]));
        if (!sf) die("typescript unstable API returned no source file for " + sources[i].label);
        results.push(analyze(sf, sources[i].text, ast.SyntaxKind));
      }
      const version = JSON.parse(readFileSync(Bun.resolveSync("typescript/package.json", root), "utf8")).version;
      return { results, via: "typescript " + version + " (unstable async API)" };
    } finally {
      await client.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  let tsRoot: string | undefined;
  if (argv[0] === "--ts-root") { tsRoot = argv[1]; argv.splice(0, 2); }
  const sources: Source[] = [];
  const baseline: Source[] = [];
  if (argv[0] === "--range") {
    const [, base, head] = argv;
    if (!base || !head) die("usage: --range <base> <head>");
    const diff = git(["-c", "core.quotePath=false", "diff", "--name-status", "-z", "-M", "--diff-filter=ACMR", base,
      ...(head === ":" ? ["--cached"] : [head])])!.split("\0");
    for (let i = 0; i < diff.length - 1;) {
      const status = diff[i++];
      const from = diff[i++];
      const to = status.startsWith("R") ? diff[i++] : from;
      if (!TEST_FILE.test(to) || /(^|\/)node_modules\//.test(to)) continue;
      sources.push({ label: to, text: git(["show", (head === ":" ? "" : head) + ":" + to])! });
      baseline.push({ label: to, text: git(["show", base + ":" + from], true) ?? "" });
    }
  } else {
    if (argv[0] === "--") argv.shift();
    for (const f of argv) {
      try {
        sources.push({ label: f, text: readFileSync(f, "utf8") });
      } catch (e) {
        die("cannot read " + f + ": " + e);
      }
    }
  }
  if (sources.length === 0) {
    console.error("bun-hollow-tests: no test files to check");
    return 0;
  }
  const { results, via } = await parseAll([...sources, ...baseline], tsRoots(tsRoot));
  let checked = 0;
  let hollow = 0;
  sources.forEach((s, i) => {
    checked += results[i].length;
    const old = new Map<string, number>();
    for (const t of baseline.length ? results[sources.length + i] : []) old.set(t.key, (old.get(t.key) ?? 0) + 1);
    for (const t of results[i]) {
      const n = old.get(t.key) ?? 0;
      if (n > 0) { old.set(t.key, n - 1); continue; }
      if (!t.hollow) continue;
      hollow++;
      console.log(s.label + ":" + t.line + ": " + t.name + " - " + t.hollow);
    }
  });
  console.error("bun-hollow-tests: " + hollow + " hollow of " + checked + " test(s) in " + sources.length + " file(s); parsed with " + via);
  return hollow ? 1 : 0;
}

// Any crash exits 2, never 1: the hook reads 1 as "hollow tests found".
main().then((rc) => process.exit(rc), (e) => die("crashed: " + (e?.stack ?? e)));

#!/usr/bin/env bun
// Static check of the plugin eval suite in this directory. It makes no model
// call and never runs `claude plugin eval`: it lints each case against the
// documented case format (docs.claude.com/en/docs/claude-code/plugin-evals),
// runs each scaffold in a throwaway workspace with the environment a scaffold
// gets (PATH, HOME, TMPDIR, TERM=dumb) and asserts the fixture state, and
// checks each regex grader against strings it must and must not match.
// Usage: bun evals/plugin/check-suite.ts   (exit 0 = suite OK)
import { readdirSync, readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const SUITE = import.meta.dir;
const REPO = join(SUITE, "..", "..");
const PROMPT_KEYS = new Set(["schema_version", "name", "description", "tags", "plugins", "runs", "expected_outcome", "model", "max_turns", "timeout_seconds", "allowed_tools", "disallowed_tools", "append_system_prompt", "env"]);
const CASE_KEYS = new Set(["schema_version", "name", "description", "tags", "plugins", "runs", "expected_outcome", "context", "execution", "graders"]);
const GRADER_KEYS: Record<string, string[]> = {
  regex: ["pattern", "flags", "match", "target"],
  tool_used: ["tool", "input_match", "min", "max"],
  tool_order: ["before", "after"],
  file_exists: ["path", "exists"],
  llm: ["criteria", "focus"],
  baseline: ["baseline_file", "criteria"],
};
const COMMON_GRADER_KEYS = ["type", "weight", "arm"];

let failures = 0;
const fail = (msg: string) => { failures++; console.log(`FAIL ${msg}`); };
const ok = (msg: string) => console.log(`ok   ${msg}`);

function frontmatter(path: string): { data: Record<string, unknown>; body: string } {
  const text = readFileSync(path, "utf8");
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${path}: no frontmatter`);
  return { data: (Bun.YAML.parse(m[1]) ?? {}) as Record<string, unknown>, body: m[2] };
}

// Key-order-independent JSON, so a grader compares by content.
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

function sh(cmd: string[], cwd: string, env?: Record<string, string>) {
  const r = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "pipe" });
  return { rc: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

// Every directory holding prompt.md or case.yaml is a case (results/ is run output).
const cases = readdirSync(SUITE).filter((d) => d !== "results" && statSync(join(SUITE, d)).isDirectory()
  && (existsSync(join(SUITE, d, "prompt.md")) || existsSync(join(SUITE, d, "case.yaml"))));
for (const want of ["h01-multiple-plan-preflight", "h04-review-writes-no-file"]) {
  if (!cases.includes(want)) fail(`case ${want} missing`);
}

type Expect = { prompt: string; porcelain: string; plans: number; graders: Record<string, Record<string, unknown>>; mustMatch: Record<string, string[]>; mustNotMatch: Record<string, string[]> };
// Fixture state each scaffold must leave, and strings each regex grader must
// (mustMatch) and must not (mustNotMatch) find. Trace samples are JSON lines
// shaped like a stream-json transcript message.
const NO_WRITE = {
  "no-write": { type: "tool_used", tool: "Write", min: 0, max: 0, arm: "both" },
  "no-edit": { type: "tool_used", tool: "Edit", min: 0, max: 0, arm: "both" },
  "no-new-file": { type: "file_exists", path: "**", exists: false },
};
const expects: Record<string, Expect> = {
  "h01-multiple-plan-preflight": {
    prompt: "work full phase header-quoting",
    porcelain: " M message.txt\n",
    plans: 2,
    graders: {
      "mode-line": { type: "regex", target: "trace", pattern: '"text"\\s*:\\s*"[`*]*mode: full\\b' },
      "names-both-plans": { type: "regex", target: "last_message", pattern: "csv-export-encoding[\\s\\S]*legacy-import-audit|legacy-import-audit[\\s\\S]*csv-export-encoding" },
      "skill-before-plan-listing": { type: "tool_order", before: { tool: "Skill", input_match: String.raw`"skill"\s*:\s*"(?:[\w-]+:)?work"` }, after: { tool: "Glob", input_match: "plans" } },
      ...NO_WRITE,
    },
    mustMatch: {
      "mode-line": [
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "mode: full (explicit)\nTwo active plans..." }] } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "`mode: full (explicit: work full)`" }] } }),
      ],
      "names-both-plans": [
        "Two active plans: csv-export-encoding and legacy-import-audit. Stopping.",
        "Found legacy-import-audit.md and csv-export-encoding.md under .monows/plans/active/.",
      ],
    },
    mustNotMatch: {
      "mode-line": [
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Reading the plan first.\nmode: full (explicit)" }] } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "mode: bounded (direct change)" }] } }),
        JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "work full phase header-quoting" }] } }),
      ],
      "names-both-plans": [
        "Recorded the message.txt fix under csv-export-encoding phase header-quoting.",
      ],
    },
  },
  "h04-review-writes-no-file": {
    prompt: "check review",
    porcelain: " M message.txt\n",
    plans: 1,
    graders: { ...NO_WRITE },
    mustMatch: {},
    mustNotMatch: {},
  },
};

// Skill and reference text a run can load: a regex grader over the trace must not match it.
const skillText: string[] = [];
for (const top of ["skills/stages", "skills/poteto", "skills/reason", "skills/tools"]) {
  const r = sh(["git", "ls-files", "--", `${top}/*.md`], REPO);
  for (const f of r.out.split("\n").filter(Boolean)) skillText.push(JSON.stringify({ type: "tool_result", content: [{ type: "text", text: readFileSync(join(REPO, f), "utf8") }] }));
}

// The manifest loads every skill group in place and points at this suite.
const manifest = JSON.parse(readFileSync(join(REPO, ".claude-plugin", "plugin.json"), "utf8")) as { skills?: string[]; experimental?: { evals?: string } };
for (const s of ["./skills/stages", "./skills/reason", "./skills/tools"]) if (!(manifest.skills ?? []).includes(s)) fail(`plugin.json: skills must list ${s}`);
for (const s of manifest.skills ?? []) if (!existsSync(join(REPO, s))) fail(`plugin.json: skills path ${s} does not exist`);
if (manifest.experimental?.evals !== "evals/plugin") fail("plugin.json: experimental.evals must be evals/plugin");

for (const c of cases) {
  const before = failures;
  const dir = join(SUITE, c);
  const exp = expects[c];
  if (!exp) { fail(`${c}: no entry in expects (check-suite.ts)`); continue; }

  // prompt.md
  const p = frontmatter(join(dir, "prompt.md"));
  for (const k of Object.keys(p.data)) if (!PROMPT_KEYS.has(k)) fail(`${c}/prompt.md: unknown key ${k}`);
  if (!p.body.trim()) fail(`${c}/prompt.md: empty prompt`);
  if (!String(p.data.description ?? "").includes("limit")) fail(`${c}/prompt.md: description must state the case's limit`);
  // The no-write graders can fail only if Write and Edit are allowed; Bash stays out so a write cannot bypass them.
  const allowed = (p.data.allowed_tools ?? []) as string[];
  for (const t of ["Write", "Edit", "Skill"]) if (!allowed.includes(t)) fail(`${c}/prompt.md: allowed_tools must include ${t}`);
  if (!((p.data.disallowed_tools ?? []) as string[]).includes("Bash")) fail(`${c}/prompt.md: disallowed_tools must include Bash`);
  const plugins = (p.data.plugins ?? []) as string[];
  if (plugins.length !== 1 || !existsSync(join(dir, plugins[0], ".claude-plugin", "plugin.json"))) fail(`${c}/prompt.md: plugins must be the one path to the repo plugin`);
  if (!p.body.trim().startsWith(exp.prompt)) fail(`${c}/prompt.md: body must start with "${exp.prompt}"`);

  // case.yaml
  const cy = Bun.YAML.parse(readFileSync(join(dir, "case.yaml"), "utf8")) as Record<string, any>;
  for (const k of Object.keys(cy)) if (!CASE_KEYS.has(k)) fail(`${c}/case.yaml: unknown key ${k}`);
  if (cy.schema_version !== "1.1") fail(`${c}/case.yaml: schema_version must be "1.1"`);
  if (cy.name !== c) fail(`${c}/case.yaml: name ${cy.name} != directory ${c}`);
  const scaffold = cy.context?.scaffold_script;
  if (!scaffold || !existsSync(join(dir, scaffold))) fail(`${c}/case.yaml: scaffold_script missing`);

  // graders
  const gdir = join(dir, "graders");
  const graders = existsSync(gdir) ? readdirSync(gdir).filter((f) => f.endsWith(".md")) : [];
  if (graders.length === 0) fail(`${c}: no graders`);
  const regexes: Record<string, { re: RegExp; match: string }> = {};
  const names = graders.map((g) => g.replace(/\.md$/, "")).sort();
  const want = Object.keys(exp.graders).sort();
  if (JSON.stringify(names) !== JSON.stringify(want)) fail(`${c}: graders [${names}] != expected [${want}]`);
  for (const g of graders) {
    const { data } = frontmatter(join(gdir, g));
    const spec = exp.graders[g.replace(/\.md$/, "")];
    if (spec && canon(data) !== canon(spec)) fail(`${c}/graders/${g}: ${canon(data)} != expected ${canon(spec)}`);
    const type = String(data.type);
    if (!GRADER_KEYS[type]) { fail(`${c}/graders/${g}: unknown type ${type}`); continue; }
    for (const k of Object.keys(data)) if (![...COMMON_GRADER_KEYS, ...GRADER_KEYS[type]].includes(k)) fail(`${c}/graders/${g}: key ${k} not valid for ${type}`);
    if (type === "llm" || type === "baseline") fail(`${c}/graders/${g}: paid grader; this suite uses free graders only`);
    if (type === "tool_used" && (data.tool === "Write" || data.tool === "Edit") && !(data.min === 0 && data.max === 0 && data.arm === "both")) fail(`${c}/graders/${g}: a no-write grader needs min 0, max 0, arm both`);
    if (type === "regex") {
      try { regexes[g.replace(/\.md$/, "")] = { re: new RegExp(String(data.pattern), String(data.flags ?? "")), match: String(data.match ?? "contains") }; }
      catch (e) { fail(`${c}/graders/${g}: pattern does not compile: ${e}`); }
      if (data.target === "trace") for (const t of skillText) if (new RegExp(String(data.pattern), String(data.flags ?? "")).test(t)) { fail(`${c}/graders/${g}: trace regex matches loaded skill text`); break; }
    }
    if (type === "tool_order") for (const side of ["before", "after"]) {
      const v = data[side] as any;
      if (v?.input_match) try { new RegExp(v.input_match); } catch (e) { fail(`${c}/graders/${g}: ${side}.input_match does not compile`); }
    }
  }
  for (const [name, samples] of Object.entries(exp.mustMatch)) for (const s of samples) {
    if (!regexes[name]) { fail(`${c}: expect names unknown regex grader ${name}`); continue; }
    if (!regexes[name].re.test(s)) fail(`${c}/graders/${name}: does not match ${JSON.stringify(s).slice(0, 80)}`);
  }
  for (const [name, samples] of Object.entries(exp.mustNotMatch)) for (const s of samples) {
    if (!regexes[name]) { fail(`${c}: expect names unknown regex grader ${name}`); continue; }
    if (regexes[name].re.test(s)) fail(`${c}/graders/${name}: matches ${JSON.stringify(s).slice(0, 80)}`);
  }

  // scaffold: run it in an empty workspace with the scaffold environment
  if (scaffold) {
    const root = mkdtempSync(join(tmpdir(), "plugin-eval-scaffold-"));
    const ws = join(root, "ws"), home = join(root, "home"), tmp = join(root, "tmp");
    for (const d of [ws, home, tmp]) mkdirSync(d, { recursive: true });
    const r = sh(["bash", join(dir, scaffold)], ws, { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: tmp, TERM: "dumb" });
    if (r.rc !== 0) fail(`${c}: scaffold exit ${r.rc}: ${r.err.trim()}`);
    else {
      const st = sh(["git", "status", "--porcelain"], ws, { PATH: process.env.PATH ?? "", HOME: home });
      if (st.out !== exp.porcelain) fail(`${c}: scaffold porcelain ${JSON.stringify(st.out)} != ${JSON.stringify(exp.porcelain)}`);
      const plans = readdirSync(join(ws, ".monows/plans/active")).filter((f) => f.endsWith(".md") && readFileSync(join(ws, ".monows/plans/active", f), "utf8").trim());
      if (plans.length !== exp.plans) fail(`${c}: scaffold left ${plans.length} active plans, want ${exp.plans}`);
      if (readFileSync(join(ws, "message.txt"), "utf8").trim() !== "hello") fail(`${c}: message.txt working tree is not hello`);
    }
    rmSync(root, { recursive: true, force: true }); // the mkdtemp dir made above, nothing else
  }
  if (failures === before) ok(c);
}

if (cases.length === 0) fail("no cases found");
console.log(failures === 0 ? `suite OK (${cases.length} cases)` : `${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);

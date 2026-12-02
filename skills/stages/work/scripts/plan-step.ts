#!/usr/bin/env bun
// plan-step.ts — make one plan transition per call and prove it by reading the plan back.
// TypeScript port of plan-step.sh; same subcommands, preconditions, read-back
// proof, printed state and exit codes. Run with bun: `bun plan-step.ts ...`.
//
// Usage:
//   plan-step.ts <start|done|gate|close> <phase-slug> [options] [PLAN]
//
//   start   the phase must be planned (or in-progress, a resume), every
//           depends_on phase done and no other phase in-progress (a checked
//           one may wait for an earlier phase); sets the phase status: and
//           Current State (active_phase, lifecycle_status) to in-progress and
//           appends one start entry to ## Log.
//   done    the phase must be in-progress in both places; appends one done
//           entry to ## Log built from --task and --entry; changes no status.
//           The plan's first done needs a baseline: line above it.
//   gate    the phase must be in-progress in both places; appends the judge's
//           entry (--entry) to ## Validation with its first-line timestamp
//           from date -u. APPROVED or APPROVE_WITH_REQUESTS sets the phase and
//           lifecycle_status to checked; REQUEST_CHANGES keeps in-progress and
//           needs --blockers.
//   close   the phase must be checked, every earlier phase done, the phase's
//           latest Validation entry approving and Current State blockers none
//           (--blockers none clears an old blocker line; without it the line
//           must already be none). When Current State names the phase,
//           lifecycle_status must be checked and both become done. When it
//           names another phase (one that ran while this one waited at
//           checked), lifecycle_status must equal that phase's status and only
//           this phase's status: line changes. Appends nothing. Moving the plan
//           to completed/, the absorb entry and compaction stay manual.
//
// Options:
//   --entry FILE|-     entry text, from FILE or stdin (-). start: optional
//                      one-line text; done: required one-line text written
//                      after "<phase>[/<task>] — done — "; gate: required
//                      Validation entry, first line "- [<UTC> — ]phase
//                      `<slug>` — verdict: <VERDICT> — mode: ...", every
//                      further line indented; close: not accepted. CRs and
//                      trailing blanks are stripped from every line.
//   --task ID          done only: the task id, written as <phase>/<ID>.
//   --blockers TEXT    sets the Current State blockers: line
//   --open-items TEXT  sets the Current State open_items: line
//   --next TEXT        sets the Current State exact_next_action: line
//   PLAN               the plan file; without it, the one non-empty
//                      .monows/plans/active/*.md of the current repository.
//
// The script writes only the phase status: line, existing Current State
// lines, and one append to ## Log or ## Validation, through a temp file and
// one rename. It reads the result back and compares the phase status with
// Current State (gate and close: also with the Validation tail) and the line
// count with the original plus the append, before and after the rename. A
// plan that is not writable fails the precondition. Every run prints the ## Current State and Next Action
// block and one "phase <slug>: <status>" line per phase; close also prints
// "active_plans: N", the non-empty *.md files beside PLAN.
//
// Exit codes: 0 written and read back; 1 failed precondition or read-back
// mismatch (the state lines are printed, the plan is left as it was);
// 2 usage error (nothing written).

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const USAGE = `plan-step.ts <start|done|gate|close> <phase-slug> [options] [PLAN]

  start   the phase must be planned (or in-progress, a resume), every
          depends_on phase done and no other phase in-progress; sets the phase
          status: and Current State (active_phase, lifecycle_status) to
          in-progress and appends one start entry to ## Log.
  done    the phase must be in-progress in both places; appends one done entry
          to ## Log built from --task and --entry; changes no status. The
          plan's first done needs a baseline: line above it.
  gate    the phase must be in-progress in both places; appends the judge's
          entry (--entry) to ## Validation with its first-line timestamp.
          APPROVED or APPROVE_WITH_REQUESTS sets the phase and
          lifecycle_status to checked; REQUEST_CHANGES keeps in-progress and
          needs --blockers.
  close   the phase must be checked, every earlier phase done, the phase's
          latest Validation entry approving and Current State blockers none.
          Appends nothing.

Options:
  --entry FILE|-     entry text, from FILE or stdin (-)
  --task ID          done only: the task id, written as <phase>/<ID>
  --blockers TEXT    sets the Current State blockers: line
  --open-items TEXT  sets the Current State open_items: line
  --next TEXT        sets the Current State exact_next_action: line
  PLAN               the plan file; without it, the one non-empty
                     .monows/plans/active/*.md of the current repository.

Exit codes: 0 written and read back; 1 failed precondition or read-back
mismatch (the plan is left as it was); 2 usage error (nothing written).`;

const EM = "—"; // em-dash used in plan entries

type Cmd = "start" | "done" | "gate" | "close";

interface PhaseInfo {
  slug: string;
  status: string;
  deps: string; // space-separated phase slugs, or "-"
}

interface VerdictInfo {
  phase: string;
  verdict: string;
}

interface PlanInfo {
  phases: PhaseInfo[];
  csRaw: Map<string, string>; // first Current State line per field, trimmed, backticks kept
  verdicts: VerdictInfo[];
  sections: Set<string>;
  hasBaseline: boolean;
  hasDone: boolean;
  lastLog: string;
}

// ---------- small helpers ----------

function trim(s: string): string {
  return s.replace(/^\s+|\s+$/g, "");
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lineCount(text: string): number {
  if (text === "") return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

function utf8(buf: Buffer, what: string): string {
  // plan-step.sh is byte-oriented; Node's utf8 decode would replace invalid
  // bytes with U+FFFD and the rewrite would then write those replacements
  // into sections the transition does not own. Fail closed instead: a plan
  // that is not valid UTF-8 is refused before anything is written.
  try {
    // ignoreBOM keeps a leading U+FEFF so the rewrite writes the BOM back.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new Error(`${what} is not valid UTF-8`);
  }
}

function readText(p: string): string {
  return utf8(fs.readFileSync(p), p);
}

// ---------- entry sanitizing (port of the sed/awk pipeline) ----------

function sanitizeEntry(raw: string): string {
  // $(cat): drop trailing newlines; sed: strip trailing blanks per line;
  // awk: drop leading blank lines; final $(...): drop trailing blank lines.
  const s = raw.replace(/\n+$/, "");
  let lines = s.split("\n").map((l) => l.replace(/[ \t\r\v\f]+$/, ""));
  let start = 0;
  while (start < lines.length && lines[start] === "") start++;
  lines = lines.slice(start);
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") end--;
  lines = lines.slice(0, end);
  return lines.join("\n");
}

// ---------- plan parsing (port of the awk parse) ----------

function parsePlan(text: string): PlanInfo {
  const lines = splitLines(text);
  const info: PlanInfo = {
    phases: [],
    csRaw: new Map(),
    verdicts: [],
    sections: new Set(),
    hasBaseline: false,
    hasDone: false,
    lastLog: "",
  };
  let sec = "";
  let slug = "";
  let st = "";
  let deps = "-";
  let dseen = false;
  const seenCs = new Set<string>();
  const endphase = () => {
    if (slug !== "") info.phases.push({ slug, status: st, deps });
    slug = "";
  };
  for (const line of lines) {
    if (line.startsWith("## ")) {
      endphase();
      sec = line.slice(3);
      info.sections.add(sec);
      continue;
    }
    if (sec === "Phases and Verification") {
      if (line.startsWith("- phase_slug:")) {
        endphase();
        let s = line.replace(/^- phase_slug:/, "").replace(/`/g, "");
        slug = trim(s);
        st = "";
        deps = "-";
        dseen = false;
        continue;
      }
      if (line.startsWith("- ")) {
        endphase();
        continue;
      }
      if (slug !== "" && st === "" && /^[ \t]+status:/.test(line)) {
        st = trim(line.replace(/^[ \t]+status:/, "").replace(/`/g, ""));
      }
      if (slug !== "" && !dseen) {
        const i = line.indexOf("depends_on:");
        if (i >= 0) {
          dseen = true;
          let s = line.slice(i + "depends_on:".length);
          const k = s.indexOf("|");
          if (k >= 0) s = s.slice(0, k);
          s = trim(s.replace(/[`,]/g, " ")).replace(/\s+/g, " ");
          deps = s === "none" || s === "" ? "-" : s;
        }
      }
      continue;
    }
    if (sec === "Current State and Next Action" && /^- [a-z_]+:/.test(line)) {
      const f = line.slice(2).replace(/:.*/, "");
      const v = trim(line.replace(/^- [a-z_]+:/, ""));
      if (!seenCs.has(f)) {
        seenCs.add(f);
        info.csRaw.set(f, v);
      }
      continue;
    }
    if (sec === "Validation" && line.startsWith("- ")) {
      const l = line.replace(/`/g, "");
      let p = "";
      const pm = l.match(/phase (\S+)/);
      if (pm) p = pm[1];
      let v = "";
      const vm = line.match(/`?verdict`?[ \t]*[:`][ \t]*`?(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)/);
      if (vm) v = vm[0].replace(/.*[^A-Z_]/, "");
      info.verdicts.push({ phase: p, verdict: v });
      continue;
    }
    if (sec === "Log" && line.startsWith("- ")) {
      info.lastLog = line;
      if (!info.hasDone && /(^- [^ \t]+ | — )done([ \t:(]|$)/.test(line)) info.hasDone = true;
      if (
        !info.hasDone &&
        !info.hasBaseline &&
        /baseline:[ \t]*[0-9a-f]{6}[0-9a-f]+[ \t].*rc=[0-9]+/.test(line)
      )
        info.hasBaseline = true;
    }
  }
  endphase();
  return info;
}

// ---------- query helpers ----------

function statusOf(info: PlanInfo, slug: string): string {
  const p = info.phases.find((x) => x.slug === slug);
  return p ? p.status : "";
}

function depsOf(info: PlanInfo, slug: string): string {
  const p = info.phases.find((x) => x.slug === slug);
  if (!p || p.deps === "-") return "";
  return p.deps;
}

function csRaw(info: PlanInfo, field: string): string {
  return info.csRaw.get(field) ?? "";
}

function cs(info: PlanInfo, field: string): string {
  return csRaw(info, field).replace(/`/g, "");
}

function hasPhase(info: PlanInfo, slug: string): boolean {
  return info.phases.some((p) => p.slug === slug);
}

function latestVerdict(info: PlanInfo, slug: string): string {
  let v = "";
  for (const x of info.verdicts) if (x.phase === slug) v = x.verdict;
  return v;
}

function earlierNotDone(info: PlanInfo, slug: string): string[] {
  const idx = info.phases.findIndex((p) => p.slug === slug);
  if (idx < 0) return [];
  return info.phases.slice(0, idx).filter((p) => p.status !== "done").map((p) => p.slug);
}

// ---------- last Validation entry (port of last_validation) ----------

function lastValidation(text: string): string {
  const lines = splitLines(text);
  let inv = false;
  let e = "";
  for (const line of lines) {
    if (line.startsWith("## ")) {
      inv = line === "## Validation";
      continue;
    }
    if (inv && line.startsWith("- ")) {
      e = line;
      continue;
    }
    if (inv && e !== "") e += "\n" + line;
  }
  return e.replace(/\s+$/, "");
}

// ---------- show (port of show) ----------

function show(planPath: string, cmd: Cmd): void {
  const text = readText(planPath);
  const lines = splitLines(text);
  let on = false;
  let held: string[] = [];
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith("## ")) on = line === "## Current State and Next Action";
    if (on) {
      if (/^[ \t]*$/.test(line)) {
        held.push(line);
        continue;
      }
      out.push(...held);
      held = [];
      out.push(line);
    }
  }
  process.stdout.write(out.join("\n") + "\n");
  const info = parsePlan(text);
  for (const p of info.phases) {
    process.stdout.write(`phase ${p.slug}: ${p.status === "" ? "(no status)" : p.status}\n`);
  }
  if (cmd === "close") {
    const dir = path.dirname(planPath);
    let n = 0;
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(".") || !f.endsWith(".md")) continue;
      try {
        if (fs.statSync(path.join(dir, f)).size > 0) n++;
      } catch {
        /* skip */
      }
    }
    process.stdout.write(`active_plans: ${n}\n`);
  }
}

// ---------- rewrite (port of the awk rewrite) ----------

interface RewriteOpts {
  slug: string;
  newStatus: string;
  loge: string;
  vale: string;
  setFields: Map<string, string>;
}

function rewritePlan(text: string, o: RewriteOpts): string {
  const lines = splitLines(text);
  const out: string[] = [];
  let sec = "";
  let app = false;
  let blk = false;
  let stdone = false;
  const wrote = new Set<string>();
  let held: string[] = [];
  const flush = () => {
    if (sec === "Log" && o.loge !== "") out.push(o.loge);
    if (sec === "Validation" && o.vale !== "") out.push("", ...o.vale.split("\n"));
    out.push(...held);
    held = [];
  };
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (app) flush();
      sec = line.slice(3);
      app = sec === "Log" || sec === "Validation";
      blk = false;
      out.push(line);
      continue;
    }
    if (app) {
      if (/^[ \t]*$/.test(line)) {
        held.push(line);
        continue;
      }
      out.push(...held);
      held = [];
      out.push(line);
      continue;
    }
    let printed = false;
    if (sec === "Phases and Verification") {
      if (line.startsWith("- phase_slug:")) {
        const s = line.replace(/^- phase_slug:/, "").replace(/[` \t]/g, "");
        blk = s === o.slug;
        stdone = false;
      } else if (line.startsWith("- ")) {
        blk = false;
      } else if (blk && !stdone && /^[ \t]+status:/.test(line)) {
        const m = line.match(/^[ \t]+status:[ \t]*/);
        if (m) {
          out.push(m[0] + o.newStatus);
          stdone = true;
          printed = true;
        }
      }
    }
    if (!printed && sec === "Current State and Next Action" && /^- [a-z_]+:/.test(line)) {
      const f = line.slice(2).replace(/:.*/, "");
      if (o.setFields.has(f) && !wrote.has(f)) {
        wrote.add(f);
        out.push(`- ${f}: ${o.setFields.get(f)}`);
        printed = true;
      }
    }
    if (!printed) out.push(line);
  }
  if (app) flush();
  return out.join("\n") + "\n";
}

// ---------- verify (port of verify) ----------

interface Ctx {
  cmd: Cmd;
  phase: string;
  active: string;
  parked: number;
  expSt: string;
  expN: number;
  loge: string;
  vale: string;
  setB: boolean;
  valB: string;
  setO: boolean;
  valO: string;
  setN: boolean;
  valN: string;
}

function verifyPlan(planPath: string, c: Ctx): string[] {
  const mism: string[] = [];
  const text = readText(planPath);
  const info = parsePlan(text);
  const got = statusOf(info, c.phase);
  if (got !== c.expSt) mism.push(`read-back: phase ${c.phase} status is '${got}', expected '${c.expSt}'`);
  if (c.parked === 1) {
    const ap = cs(info, "active_phase");
    if (ap !== c.active) mism.push(`read-back: Current State active_phase is '${ap}', expected '${c.active}'`);
    const ls = cs(info, "lifecycle_status");
    const ast = statusOf(info, c.active);
    if (ls !== ast) mism.push(`read-back: Current State lifecycle_status is '${ls}', phase ${c.active} is '${ast}'`);
  } else {
    const ls = cs(info, "lifecycle_status");
    if (ls !== c.expSt) mism.push(`read-back: Current State lifecycle_status is '${ls}', phase ${c.phase} is '${c.expSt}'`);
    const ap = cs(info, "active_phase");
    if (ap !== c.phase) mism.push(`read-back: Current State active_phase is '${ap}', expected '${c.phase}'`);
  }
  if (c.setB) {
    const g = csRaw(info, "blockers");
    if (g !== c.valB) mism.push(`read-back: blockers is '${g}'`);
  }
  if (c.setO) {
    const g = csRaw(info, "open_items");
    if (g !== c.valO) mism.push(`read-back: open_items is '${g}'`);
  }
  if (c.setN) {
    const g = csRaw(info, "exact_next_action");
    if (g !== c.valN) mism.push(`read-back: exact_next_action is '${g}'`);
  }
  const n = lineCount(text);
  if (n !== c.expN)
    mism.push(`read-back: the plan has ${n} lines, expected ${c.expN} (a line outside the owned ones was added or lost)`);
  if (c.loge !== "") {
    if (info.lastLog !== c.loge) mism.push("read-back: the last ## Log entry is not the one written");
  }
  if (c.cmd === "gate") {
    const g = lastValidation(text);
    if (g !== c.vale) mism.push("read-back: the ## Validation tail is not the entry written");
    const lv = latestVerdict(info, c.phase);
    const coherent =
      (lv === "APPROVED" && c.expSt === "checked") ||
      (lv === "APPROVE_WITH_REQUESTS" && c.expSt === "checked") ||
      (lv === "REQUEST_CHANGES" && c.expSt === "in-progress");
    if (!coherent) mism.push(`read-back: the Validation tail reads '${lv}' while phase ${c.phase} is '${c.expSt}'`);
  }
  if (c.cmd === "close") {
    const lv = latestVerdict(info, c.phase);
    if (!(lv === "APPROVED" || lv === "APPROVE_WITH_REQUESTS"))
      mism.push(`read-back: the Validation tail for phase ${c.phase} reads '${lv}' while it is done`);
  }
  return mism;
}

// ---------- main ----------

let plan = "";

function dieUsage(msg: string): never {
  process.stderr.write(`plan-step.ts: ${msg}\nrun plan-step.ts --help for usage\n`);
  process.exit(2);
}

function oneLine(flag: string, value: string): void {
  if (value.includes("\n")) dieUsage(`${flag} must be one line`);
}

function fail(msg: string): never {
  process.stderr.write(`plan-step.ts: ${msg}\n`);
  if (plan !== "" && fs.existsSync(plan)) {
    try {
      show(plan, cmdGlobal);
    } catch {
      /* show is best-effort on the failure path */
    }
  }
  process.exit(1);
}

let cmdGlobal: Cmd = "start";

function utcStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}Z`;
}

async function readEntrySource(src: string): Promise<string> {
  if (src === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return utf8(Buffer.concat(chunks), "stdin");
  }
  let st: fs.Stats;
  try {
    st = fs.statSync(src);
  } catch {
    dieUsage(`no entry file: ${src}`);
  }
  if (!st.isFile()) dieUsage(`no entry file: ${src}`);
  try {
    return readText(src);
  } catch (e) {
    if (e instanceof Error && e.message.includes("not valid UTF-8")) throw e;
    dieUsage(`cannot read ${src}`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg0 = argv[0] ?? "";
  let cmd: Cmd;
  if (arg0 === "start" || arg0 === "done" || arg0 === "gate" || arg0 === "close") {
    cmd = arg0;
  } else if (arg0 === "-h" || arg0 === "--help") {
    process.stdout.write(USAGE + "\n");
    process.exit(0);
  } else if (arg0 === "") {
    dieUsage("missing subcommand (start|done|gate|close)");
  } else {
    dieUsage(`unknown subcommand: ${arg0}`);
  }
  cmdGlobal = cmd;
  const rest = argv.slice(1);
  const phase = rest[0] ?? "";
  if (phase === "") dieUsage("missing phase slug");
  if (phase === "-h" || phase === "--help") {
    process.stdout.write(USAGE + "\n");
    process.exit(0);
  }
  if (phase.startsWith("-") || !/^[A-Za-z0-9._-]+$/.test(phase)) dieUsage(`bad phase slug: ${phase}`);
  const args = rest.slice(1);

  let task = "";
  let entrySrc = "";
  let setB = 0;
  let setO = 0;
  let setN = 0;
  let valB = "";
  let valO = "";
  let valN = "";
  let planArg = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--task" || a === "--entry" || a === "--blockers" || a === "--open-items" || a === "--next") {
      if (i + 1 >= args.length) dieUsage(`${a} needs a value`);
      const v = args[i + 1];
      if (a === "--task") task = v;
      else if (a === "--entry") entrySrc = v;
      else if (a === "--blockers") {
        setB = 1;
        valB = v;
      } else if (a === "--open-items") {
        setO = 1;
        valO = v;
      } else if (a === "--next") {
        setN = 1;
        valN = v;
      }
      i++;
    } else if (a === "-h" || a === "--help") {
      process.stdout.write(USAGE + "\n");
      process.exit(0);
    } else if (a.startsWith("-") && a !== "-") {
      dieUsage(`unknown option: ${a}`);
    } else {
      if (planArg !== "") dieUsage(`more than one PLAN: ${planArg} ${a}`);
      planArg = a;
    }
  }

  oneLine("--blockers", valB);
  oneLine("--open-items", valO);
  oneLine("--next", valN);
  if (setB === 1 && valB === "") dieUsage("--blockers is empty");
  if (setO === 1 && valO === "") dieUsage("--open-items is empty");
  if (setN === 1 && valN === "") dieUsage("--next is empty");
  if (task !== "") {
    if (cmd !== "done") dieUsage("--task is for done only");
    if (task.startsWith("-") || !/^[A-Za-z0-9._-]+$/.test(task)) dieUsage(`bad task id: ${task}`);
  }
  if (cmd === "done" || cmd === "gate") {
    if (entrySrc === "") dieUsage(`${cmd} needs --entry FILE|-`);
  }
  if (cmd === "close" && entrySrc !== "") dieUsage("close takes no --entry");

  // entry text
  let entry = "";
  if (entrySrc !== "") {
    const raw = await readEntrySource(entrySrc);
    entry = sanitizeEntry(raw);
    if (entry === "") dieUsage("the entry is empty");
  }

  const ts = utcStamp();
  let loge = "";
  let vale = "";
  let verdict = "";
  let parked = 0;
  if (cmd === "start") {
    let text = entry;
    if (text === "") text = `phase ${phase} started`;
    oneLine("the start entry", text);
    loge = `- ${ts} ${EM} ${phase} ${EM} start ${EM} ${text}`;
  } else if (cmd === "done") {
    oneLine("the done entry", entry);
    const who = task === "" ? phase : `${phase}/${task}`;
    loge = `- ${ts} ${EM} ${who} ${EM} done ${EM} ${entry}`;
  } else if (cmd === "gate") {
    const elines = entry.split("\n");
    const first = elines[0];
    const rest = elines.slice(1).join("\n");
    if (!first.startsWith("- ")) dieUsage("the Validation entry's first line must start with '- '");
    if (rest !== "" && rest.split("\n").some((l) => !/^[ \t]+\S/.test(l)))
      dieUsage("every line after the entry's first must be indented and non-blank");
    let body = first.replace(/^- /, "");
    body = body.replace(/^<UTC>[ \t]*—[ \t]*/, "");
    body = body.replace(/^`?[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ \t]*[ \t]*—[ \t]*/, "");
    const stamped = `- ${ts} ${EM} ${body}`;
    const noBt = stamped.replace(/`/g, "");
    const pm = noBt.match(/phase (\S+)/);
    const ep = pm ? pm[1] : "";
    if (ep !== phase) dieUsage(`the entry's first line names phase '${ep}', not '${phase}'`);
    const vm = stamped.match(/`?verdict`?[ \t]*[:`][ \t]*`?(APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES)/);
    verdict = vm ? vm[1] : "";
    if (verdict === "") dieUsage("the entry's first line carries no verdict: APPROVED|APPROVE_WITH_REQUESTS|REQUEST_CHANGES");
    if (verdict === "REQUEST_CHANGES" && setB !== 1) dieUsage("a REQUEST_CHANGES gate needs --blockers");
    vale = rest === "" ? stamped : `${stamped}\n${rest}`;
  }

  // plan resolution
  plan = planArg;
  if (plan === "") {
    let root = "";
    try {
      root = execSync("git rev-parse --show-toplevel", { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
    } catch {
      fail("no PLAN given and not inside a git repository");
    }
    const dir = path.join(root, ".monows", "plans", "active");
    const found: string[] = [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      names = [];
    }
    for (const f of names) {
      if (f.startsWith(".") || !f.endsWith(".md")) continue;
      const p = path.join(dir, f);
      try {
        if (fs.statSync(p).size > 0) found.push(p);
      } catch {
        /* skip */
      }
    }
    if (found.length !== 1) {
      plan = "";
      fail(`expected one non-empty active plan, found ${found.length}; pass PLAN`);
    }
    plan = found[0];
  }
  if (!fs.existsSync(plan)) {
    const p = plan;
    plan = "";
    fail(`no readable plan at ${p}`);
  }
  let st0: fs.Stats;
  try {
    st0 = fs.statSync(plan);
  } catch {
    const p = plan;
    plan = "";
    fail(`no readable plan at ${p}`);
  }
  if (!st0.isFile()) {
    const p = plan;
    plan = "";
    fail(`no readable plan at ${p}`);
  }
  try {
    fs.accessSync(plan, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    fail(`precondition: the plan ${plan} is not writable (check its mode)`);
  }

  const planText = readText(plan);
  const info = parsePlan(planText);
  if (!hasPhase(info, phase)) fail(`precondition: no phase_slug '${phase}' under ## Phases and Verification`);
  const st = statusOf(info, phase);
  const life = cs(info, "lifecycle_status");
  const active = cs(info, "active_phase");
  const needInProgress = () => {
    if (st !== "in-progress") fail(`precondition: phase ${phase} is '${st}', ${cmd} needs in-progress`);
    if (life !== "in-progress") fail(`precondition: Current State lifecycle_status is '${life}', ${cmd} needs in-progress`);
    if (active !== phase) fail(`precondition: Current State active_phase is '${active}', not ${phase}`);
  };

  let expSt = "";
  if (cmd === "start") {
    if (st !== "planned" && st !== "in-progress")
      fail(`precondition: phase ${phase} is '${st}', start needs planned or in-progress`);
    const others = info.phases
      .filter((p) => p.slug !== phase && p.status === "in-progress")
      .map((p) => `${p.slug}(${p.status})`)
      .join(" ");
    if (others !== "") fail(`precondition: another phase is open: ${others}; close it before starting ${phase}`);
    const deps = depsOf(info, phase);
    if (deps !== "") {
      for (const d of deps.split(" ")) {
        const ds = statusOf(info, d);
        if (ds !== "done") fail(`precondition: depends_on phase ${d} is '${ds === "" ? "missing" : ds}', not done`);
      }
    }
    if (!info.sections.has("Log")) fail("precondition: the plan has no ## Log section");
    expSt = "in-progress";
  } else if (cmd === "done") {
    needInProgress();
    if (!info.sections.has("Log")) fail("precondition: the plan has no ## Log section");
    if (!info.hasDone && !info.hasBaseline)
      fail("precondition: the plan's first done needs a baseline: <sha> <cmd> rc=<n> line above it in ## Log (BASELINE guard; scripts/workflow/baseline.sh)");
    expSt = "in-progress";
  } else if (cmd === "gate") {
    needInProgress();
    if (!info.sections.has("Validation")) fail("precondition: the plan has no ## Validation section");
    expSt = verdict === "REQUEST_CHANGES" ? "in-progress" : "checked";
  } else {
    // close
    if (st !== "checked") fail(`precondition: phase ${phase} is '${st}', close needs checked`);
    if (active === phase) {
      if (life !== "checked") fail(`precondition: Current State lifecycle_status is '${life}', close needs checked`);
    } else {
      const ast = statusOf(info, active);
      if (life !== ast)
        fail(`precondition: Current State active_phase is '${active}' (status '${ast === "" ? "none" : ast}') while lifecycle_status is '${life}'; close refuses a skewed Current State`);
      parked = 1;
    }
    const open = earlierNotDone(info, phase).join(" ");
    if (open !== "") fail(`precondition: earlier phases not done: ${open}`);
    const lv = latestVerdict(info, phase);
    if (!(lv === "APPROVED" || lv === "APPROVE_WITH_REQUESTS"))
      fail(`precondition: the latest Validation entry for phase ${phase} is '${lv === "" ? "none" : lv}', close needs APPROVED or APPROVE_WITH_REQUESTS`);
    expSt = "done";
  }

  // blockers value close leaves in the plan
  let blockersFinal = valB;
  if (cmd === "close" && setB !== 1) blockersFinal = cs(info, "blockers");
  if (cmd === "close" && blockersFinal !== "none")
    fail(`precondition: Current State blockers is '${blockersFinal}', close needs none; pass --blockers none once the blocker is resolved`);

  // Current State fields the rewrite owns
  const setFields = new Map<string, string>();
  if (parked !== 1) {
    setFields.set("active_phase", phase);
    setFields.set("lifecycle_status", expSt);
  }
  if (setB === 1) setFields.set("blockers", valB);
  if (setO === 1) setFields.set("open_items", valO);
  if (setN === 1) setFields.set("exact_next_action", valN);

  const expN =
    lineCount(planText) +
    (loge !== "" ? 1 : 0) +
    (vale !== "" ? 1 + vale.split("\n").length : 0);

  // temp file beside the plan, preserve mode, one rename
  const dir = path.dirname(plan);
  const tmp = path.join(dir, `.plan-step.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  const cleanup = () => {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* already gone */
    }
  };
  try {
    fs.copyFileSync(plan, tmp);
    fs.writeFileSync(tmp, rewritePlan(planText, { slug: phase, newStatus: expSt, loge, vale, setFields }));
  } catch {
    cleanup();
    fail(`cannot write the temp file ${tmp}`);
  }

  const ctx: Ctx = {
    cmd,
    phase,
    active,
    parked,
    expSt,
    expN,
    loge,
    vale,
    setB: setB === 1,
    valB,
    setO: setO === 1,
    valO,
    setN: setN === 1,
    valN,
  };
  const mism1 = verifyPlan(tmp, ctx);
  if (mism1.length > 0) {
    for (const m of mism1) process.stderr.write(`plan-step.ts: ${m}\n`);
    cleanup();
    fail("read-back mismatch: the plan was left as it was");
  }
  try {
    fs.renameSync(tmp, plan);
  } catch {
    cleanup();
    fail(`cannot rename ${tmp} onto ${plan}`);
  }
  const mism2 = verifyPlan(plan, ctx);
  if (mism2.length > 0) {
    for (const m of mism2) process.stderr.write(`plan-step.ts: ${m}\n`);
    fail("read-back mismatch after the rename");
  }
  show(plan, cmd);
}

main().catch((e) => {
  process.stderr.write(`plan-step.ts: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});

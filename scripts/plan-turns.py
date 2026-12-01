#!/usr/bin/env python3
"""Count, per phase, the model turns that touched one plan.

Usage: plan-turns.py PLAN [TRANSCRIPTS_DIR]

PLAN is a plan markdown file. TRANSCRIPTS_DIR holds Claude Code transcripts laid
out as <dir>/<project>/<session>.jsonl, with sub-agents under
<dir>/<project>/<session>/subagents/*.jsonl; it defaults to ~/.claude/projects.
When that default directory is absent the script names the reason and exits 0.
Usage errors exit 2. Reads only; prints no session id and no transcript path.

Phases come from the plan's `phase_slug:` lines. A phase's window opens at its
`start` entry in `## Log` where one exists, even when an earlier entry names
the phase; otherwise at the first Log entry that names the phase. It closes at
the phase's first verdict entry in `## Validation`. A stamp written to the
minute covers that whole minute. A phase with no window is named with the reason.

A plan turn is one model turn (one assistant message, grouped by message id)
with its own timestamp inside the window, in which:
  - an outer tool call names the plan path, or
  - a call made inside a Code Mode script names the plan path, or
  - a Bash command (outer or inside a script) runs plan-step.sh, baseline.sh
    or plan-slice.sh; a mention (an edit, a grep) does not count.
A command runs a plan script when one of its simple commands starts with it, past
assignments, env, time, a shell word, the keywords if then else elif do while until
! {, nohup, sudo, command, and timeout or gtimeout with its flags and duration;
bash -n (a syntax check) and command with -v or -V (a lookup) run nothing, nor do type,
which, test and [. Simple commands split on unquoted ; newline && || | & ( ) $( and
backtick, so a run inside $( ), backticks, "$( )" or bash -c '...' counts, and a
name inside quotes, a comment or a here-string is a mention; a ( inside double
quotes opens no subshell, and << inside $(( )), an arithmetic (( )) command (where
a command starts) or for (( )) is a shift, not a heredoc. A heredoc
body is a mention, unless a shell reads it (bash <<'EOF'), when its lines are
commands too.
The plan path is .monows/plans/active/SLUG.md or .monows/plans/completed/SLUG.md,
absolute or relative. A turn that only runs a plan script counts when its
session family (a main session and its sub-agents) names the plan path somewhere.

A call made inside a script is a virtual record (isVirtual, or an id starting
repl_, repl- such as repl-error-, or toolu_cc_). It belongs to the nearest
earlier non-virtual assistant message in the same file that holds a REPL call,
so a detached script's late call is not credited to a later Poll or Bash turn,
and takes that turn's timestamp; one with no such turn (a replay at the head
of a resumed file) is dropped. Virtual records are never turns of their own. A session is Code Mode
on when more than half of its outer calls, Poll left out, are REPL; a session that never
names the plan or a plan script still gets its label when its family has a plan turn.

Each phase row gives the window, plan turns of main and sub-agent sessions apart,
which way each turn counted, the Log and Validation entries the plan gained in
the window, plan turns per entry, and one line per session family:
  session N: YYYY-MM-DD claude X.Y.Z, Code Mode on|off: main N, sub-agent N
    sub-agent N: Code Mode on|off: N
"""
import datetime
import glob
import json
import os
import re
import shlex
import sys

PROJECTS = "~/.claude/projects"
DASH = chr(0x2014)
STAMP = r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)"
ENTRY = re.compile(r"^- " + STAMP + r" " + DASH + r" (.+?) " + DASH + r" (.*)$")
VERDICT = re.compile(r"^verdict: ?([A-Z_]+)")
PHASE_SLUG = re.compile(r"^\s*-?\s*phase_slug:\s*`?([A-Za-z0-9_.-]+)`?")
PLAN_SCRIPTS = ("plan-step.sh", "plan-step.ts", "baseline.sh", "plan-slice.sh")
ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
SHELLS = {"bash", "sh", "zsh", "dash", "command", "exec", "env", "time", "bun"}
SCRIPT_SHELLS = {"bash", "sh", "zsh", "dash"}
HEADS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "nohup", "sudo"}
TIMEOUTS = {"timeout", "gtimeout"}
TIMEOUT_ARG_FLAGS = {"-k", "-s", "--kill-after", "--signal"}
LOOKUP = re.compile(r"^-[pvV]*[vV][pvV]*$")  # command -v / -V: a lookup, not a run
DURATION = re.compile(r"^[0-9.]+[smhd]?$")
INNER_PREFIXES = ("repl_", "repl-", "toolu_cc_")
WAYS = ("outer call", "Code Mode script", "plan script")


def bad_usage(msg):
    print("plan-turns: " + msg, file=sys.stderr)
    print(__doc__.split("\n\n")[1], file=sys.stderr)
    sys.exit(2)


def parse_stamp(s):
    """(first second, last second) the stamp covers."""
    seconds = s.count(":") == 2
    fmt = "%Y-%m-%dT%H:%M:%SZ" if seconds else "%Y-%m-%dT%H:%MZ"
    t = datetime.datetime.strptime(s, fmt).replace(tzinfo=datetime.timezone.utc).timestamp()
    return t, t + (0.999 if seconds else 59.999)


def record_time(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def iso(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def entry_phase(field):
    field = field.strip().strip("`")
    if field.startswith("phase "):
        field = field[6:].strip().strip("`")
    return field.split("/", 1)[0]


def read_plan(path):
    phases, entries, section = [], [], None
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if line.startswith("## "):
                section = line[3:].strip()
                continue
            if section == "Phases and Verification":
                m = PHASE_SLUG.match(line)
                if m and m.group(1) not in phases:
                    phases.append(m.group(1))
            elif section in ("Log", "Validation"):
                m = ENTRY.match(line)
                if m:
                    first, last = parse_stamp(m.group(1))
                    kind = m.group(3).split(" " + DASH + " ", 1)[0].strip()
                    entries.append({"section": section, "first": first, "last": last,
                                    "phase": entry_phase(m.group(2)), "kind": kind})
    return phases, entries


def window(phase, entries):
    log = [e for e in entries if e["section"] == "Log" and e["phase"] == phase]
    verdicts = [e for e in entries if e["section"] == "Validation" and e["phase"] == phase
                and VERDICT.match(e["kind"])]
    if not log:
        return None, "no Log entry names it"
    if not verdicts:
        return None, "no verdict yet"
    starts = [e for e in log if e["kind"] == "start"]
    opening = min(starts or log, key=lambda e: e["first"])
    closing = min(verdicts, key=lambda e: e["first"])
    if closing["last"] < opening["first"]:
        return None, "its first verdict comes before its window opens"
    return {"t0": opening["first"], "t1": closing["last"], "from_start": bool(starts),
            "verdict": VERDICT.match(closing["kind"]).group(1),
            "label0": iso(opening["first"]), "label1": iso(closing["first"])}, None


def first_word(text):
    words = text.split()
    while words and (ASSIGN.match(words[0]) or words[0] in ("command", "exec", "env", "time")):
        words.pop(0)
    return os.path.basename(words[0]) if words else ""


def command_segments(line):
    """The simple commands of a shell line, split on unquoted ; newline && || | & ( ) $( and backtick.
    Quoted text stays inside its segment. A heredoc body is dropped, unless a shell reads it
    (bash <<EOF), when its lines are commands too."""
    out, cur, stack, heredocs = [], [], [], []
    dq, i, n = False, 0, len(line)

    def cut():
        text = "".join(cur).strip()
        if text:
            out.append(text)
        del cur[:]

    while i < n:
        c = line[i]
        if c == "\\":
            cur.append(line[i:i + 2])
            i += 2
            continue
        opener = "$(" if line.startswith("$(", i) else c if c in "(`" else None
        if c == "`" and stack and stack[-1][0] == "`":
            opener = None
        if opener and (not dq or opener != "("):
            prev = "".join(cur).split()  # (( opens an arithmetic command where a command starts
            arith = (line.startswith("$((", i) if opener == "$(" else opener == "(" and line.startswith("((", i)
                     and (not prev or prev[-1] in HEADS or prev[-1] == "for"))
            stack.append((")" if opener != "`" else "`", list(cur), dq, arith))
            cut()
            dq = False
            i += len(opener)
            continue
        if not dq and stack and c == stack[-1][0]:
            cut()
            _, saved, dq, _ = stack.pop()
            cur[:] = saved + ["_"]
            i += 1
            continue
        if dq:
            dq = c != '"'
            cur.append(c)
            i += 1
            continue
        if c == "'":
            j = line.find("'", i + 1)
            j = n - 1 if j < 0 else j
            cur.append(line[i:j + 1])
            i = j + 1
        elif c == '"':
            dq = True
            cur.append(c)
            i += 1
        elif line.startswith("<<", i) and not line.startswith("<<<", i) and any(s[3] for s in stack):
            cur.append("<<")  # a shift inside $(( )) or (( )), not a heredoc
            i += 2
        elif line.startswith("<<", i) and not line.startswith("<<<", i):
            m = re.compile(r"<<(-?)\s*('([^']*)'|\"([^\"]*)\"|\\?([^\s;&|<>()]+))").match(line, i)
            if not m:
                cur.append("<<")
                i += 2
                continue
            delim = next(g for g in m.groups()[2:] if g is not None)
            heredocs.append((delim, m.group(1) == "-", first_word("".join(cur)) in SCRIPT_SHELLS))
            i = m.end()
        elif c == "#" and (not cur or cur[-1][-1:].isspace()):
            j = line.find("\n", i)  # a comment runs to the end of its line
            i = n if j < 0 else j
        elif c == ")":  # unmatched, as after a case pattern
            cut()
            i += 1
        elif line.startswith("<<<", i):
            cur.append("<<<")
            i += 3
        elif c in ";\n|&":
            if c == "&" and cur and cur[-1].endswith((">", "<")):
                cur.append(c)  # a redirection such as 2>&1, not a separator
                i += 1
                continue
            cut()
            i += 2 if line.startswith(("&&", "||"), i) else 1
            if c == "\n" and heredocs:
                for delim, tabs, to_shell in heredocs:
                    body = []
                    while i < n:
                        j = line.find("\n", i)
                        j = n if j < 0 else j
                        text = line[i:j]
                        i = j + 1
                        if (text.lstrip("\t") if tabs else text) == delim:
                            break
                        body.append(text)
                    if to_shell:
                        out.extend(command_segments("\n".join(body)))
                heredocs = []
        else:
            cur.append(c)
            i += 1
    cut()
    return out


def runs_plan_script(command, depth=0):
    """True when a simple command in the line runs one of PLAN_SCRIPTS, not when it only names one."""
    if not isinstance(command, str) or depth > 3 or not any(s in command for s in PLAN_SCRIPTS):
        return False
    for segment in command_segments(command):
        try:
            words = shlex.split(segment)
        except ValueError:
            words = segment.split()
        shell = False
        while words and (ASSIGN.match(words[0]) or words[0] in SHELLS or words[0] in HEADS
                         or words[0] in TIMEOUTS or words[0].startswith("-")):
            word = words.pop(0)
            shell = shell or word in SCRIPT_SHELLS
            if word == "command" and any(LOOKUP.match(w) for w in words[:next(
                    (k for k, w in enumerate(words) if not w.startswith("-")), len(words))]):
                words = []  # command -v names a script, it runs nothing
            elif word in TIMEOUTS:
                while words and words[0].startswith("-"):
                    if words.pop(0) in TIMEOUT_ARG_FLAGS and words:
                        words.pop(0)
                if words and DURATION.match(words[0]):
                    words.pop(0)
            elif shell and re.match(r"^-[a-z]*n[a-z]*$", word):
                words = []  # bash -n checks syntax, it runs nothing
            elif shell and re.match(r"^-[a-z]*c[a-z]*$", word) and words:
                if runs_plan_script(words[0], depth + 1):  # bash -c '...'
                    return True
                words = []
        if words and os.path.basename(words[0]) in PLAN_SCRIPTS:
            return True
    return False


def scan_file(path, plan_re, seen, full=False):
    """Turns that touched the plan, outer-call counts, and whether the file names the plan.
    A file that names neither the plan nor a plan script returns early with counts None,
    unless full is set."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            raw = fh.read()
    except OSError:
        return [], 0, 0, False
    names_plan = bool(plan_re.search(raw))
    if not full and not names_plan and not any(s in raw for s in PLAN_SCRIPTS):
        return [], None, None, False
    turns, order, outer, repl = {}, [], 0, 0
    current = None  # the latest outer turn that holds a REPL call
    counted_ids = set()
    for line in raw.split("\n"):
        if '"tool_use"' not in line:
            continue
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict) or rec.get("type") != "assistant":
            continue
        msg = rec.get("message") or {}
        blocks = [b for b in (msg.get("content") or []) if isinstance(b, dict) and b.get("type") == "tool_use"]
        virtual = bool(rec.get("isVirtual")) or bool(blocks) and all(
            str(b.get("id", "")).startswith(INNER_PREFIXES) for b in blocks)
        if not virtual:
            mid = msg.get("id") or rec.get("uuid")
            if mid not in turns:
                turns[mid] = {"t": record_time(rec.get("timestamp")), "ways": set(),
                              "version": rec.get("version") or "?", "dup": mid in seen}
                order.append(mid)
                seen.add(mid)
            if any(b.get("name") == "REPL" for b in blocks):
                current = mid
        elif current is None:
            continue  # a replayed call with no script turn before it
        for b in blocks:
            bid = str(b.get("id", ""))
            if bid in counted_ids:
                continue
            counted_ids.add(bid)
            inner = virtual or bid.startswith(INNER_PREFIXES)
            if inner and current is None:
                continue
            if not inner and b.get("name") != "Poll":
                outer += 1
                repl += b.get("name") == "REPL"
            inp = b.get("input") or {}
            owner = turns[current] if inner else turns[msg.get("id") or rec.get("uuid")]
            if plan_re.search(json.dumps(inp, ensure_ascii=False)):
                owner["ways"].add(WAYS[1] if inner else WAYS[0])
            if b.get("name") == "Bash" and isinstance(inp, dict) and runs_plan_script(inp.get("command")):
                owner["ways"].add(WAYS[2])
    hits = []
    for mid in order:
        turn = turns[mid]
        if turn["ways"] and turn["t"] is not None and not turn["dup"]:
            way = next(w for w in WAYS if w in turn["ways"])
            hits.append({"t": turn["t"], "way": way, "version": turn["version"]})
    return hits, outer, repl, names_plan


def collect(tdir, slug):
    plan_re = re.compile(r"\.monows/plans/(?:active|completed)/" + re.escape(slug) + r"\.md(?![A-Za-z0-9_-]|\.[A-Za-z0-9])")
    families, seen = {}, set()
    mains = sorted(glob.glob(os.path.join(tdir, "*", "*.jsonl")))
    subs = sorted(glob.glob(os.path.join(tdir, "*", "*", "subagents", "*.jsonl")))
    for is_sub, path in [(False, p) for p in mains] + [(True, p) for p in subs]:
        key = os.path.dirname(os.path.dirname(path)) if is_sub else path[:-len(".jsonl")]
        fam = families.setdefault(key, {"main": None, "subs": [], "names_plan": False})
        hits, outer, repl, names = scan_file(path, plan_re, seen)
        info = {"hits": hits, "path": path, "outer": outer, "repl": repl}
        fam["names_plan"] = fam["names_plan"] or names
        if is_sub:
            fam["subs"].append(info)
        else:
            fam["main"] = info
    for fam in families.values():
        for info in ([fam["main"]] if fam["main"] else []) + fam["subs"]:
            if info["outer"] is None and (fam["main"] and fam["main"]["hits"] or any(s["hits"] for s in fam["subs"])):
                # a session that never names the plan, in a family that touched it: count its calls
                _, info["outer"], info["repl"], _ = scan_file(info["path"], plan_re, set(), full=True)
            outer, repl = info.pop("outer") or 0, info.pop("repl") or 0
            info["code_mode"] = bool(outer) and repl / outer > 0.5
            del info["path"]
    return list(families.values())


def in_window(hits, w, family_names_plan):
    return [h for h in hits if w["t0"] <= h["t"] <= w["t1"]
            and (h["way"] != WAYS[2] or family_names_plan)]


def on_off(flag):
    return "on" if flag else "off"


def report(phase, w, entries, families):
    print("phase %s: window %s to %s, %s, verdict %s" % (
        phase, w["label0"], w["label1"],
        "from its start entry" if w["from_start"] else "from the first entry that names it",
        w["verdict"]))
    rows, ways, n_main, n_sub = [], dict.fromkeys(WAYS, 0), 0, 0
    for fam in families:
        main_hits = in_window(fam["main"]["hits"], w, fam["names_plan"]) if fam["main"] else []
        sub_rows = []
        for sub in fam["subs"]:
            h = in_window(sub["hits"], w, fam["names_plan"])
            if h:
                sub_rows.append((min(x["t"] for x in h), sub["code_mode"], h))
        all_hits = main_hits + [x for r in sub_rows for x in r[2]]
        if not all_hits:
            continue
        for x in all_hits:
            ways[x["way"]] += 1
        first = min(main_hits or all_hits, key=lambda x: x["t"])
        n_sub_f = sum(len(r[2]) for r in sub_rows)
        n_main += len(main_hits)
        n_sub += n_sub_f
        mode = on_off(fam["main"]["code_mode"]) if fam["main"] else "unknown (no main session file)"
        rows.append((min(x["t"] for x in all_hits), first, mode, len(main_hits), n_sub_f, sorted(sub_rows, key=lambda r: r[0])))
    n_log = sum(1 for e in entries if e["section"] == "Log" and w["t0"] <= e["first"] <= w["t1"])
    n_val = sum(1 for e in entries if e["section"] == "Validation" and w["t0"] <= e["first"] <= w["t1"])
    total = n_log + n_val
    per = "%.2f" % ((n_main + n_sub) / total) if total else "n/a"
    print("  plan turns: main %d, sub-agent %d" % (n_main, n_sub))
    print("  counted by: " + ", ".join("%s %d" % (k, ways[k]) for k in WAYS))
    print("  entries: %d (Log %d, Validation %d), plan turns per entry %s" % (total, n_log, n_val, per))
    if not rows:
        print("  no session: no transcript turn touched the plan inside the window")
    for i, (_, first, mode, nm, ns, sub_rows) in enumerate(sorted(rows, key=lambda r: r[0]), 1):
        day = datetime.datetime.fromtimestamp(first["t"], datetime.timezone.utc).strftime("%Y-%m-%d")
        print("  session %d: %s claude %s, Code Mode %s: main %d, sub-agent %d" % (i, day, first["version"], mode, nm, ns))
        for j, (_, cm, h) in enumerate(sub_rows, 1):
            print("    sub-agent %d: Code Mode %s: %d" % (j, on_off(cm), len(h)))


def main(argv):
    if len(argv) not in (1, 2):
        bad_usage("want PLAN and an optional TRANSCRIPTS_DIR")
    plan = argv[0]
    if not os.path.isfile(plan):
        bad_usage("plan not found: " + plan)
    if len(argv) == 2 and not os.path.isdir(argv[1]):
        bad_usage("transcripts directory not found: " + argv[1])
    tdir = argv[1] if len(argv) == 2 else os.path.expanduser(PROJECTS)
    slug = os.path.basename(plan)
    slug = slug[:-3] if slug.endswith(".md") else slug
    if not os.path.isdir(tdir):
        print("plan %s: no transcripts: %s does not exist" % (slug, PROJECTS))
        return 0
    phases, entries = read_plan(plan)
    if not phases:
        print("plan %s: no phase_slug lines" % slug)
        return 0
    windows = [(p,) + window(p, entries) for p in phases]
    families = collect(tdir, slug) if any(w for _, w, _ in windows) else []
    print("plan %s: %d phases, %d with a window" % (slug, len(phases), sum(1 for _, w, _ in windows if w)))
    for phase, w, reason in windows:
        if w:
            report(phase, w, entries, families)
        else:
            print("phase %s: no window: %s" % (phase, reason))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

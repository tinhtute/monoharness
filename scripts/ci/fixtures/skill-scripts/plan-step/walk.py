#!/usr/bin/env python3
"""State walk for plan-step.sh: a plan with alpha done and N independent phases;
tries every start / gate / close call from every reachable state, each on its own
copy under a temp directory. Fails (exit 1) when a reachable state cannot reach the
state with every phase done, when a refusal changes the plan, leaves a temp file or
exits other than 1, when two phases are in-progress, or when Current State
lifecycle_status differs from its active phase's status.
Run by scripts/ci/test-skill-scripts.sh with N=2.
Usage: python3 -I walk.py PLAN_STEP_SH [N_PHASES]  (N from 1 to 4, default 3)"""
import os, re, subprocess, sys, tempfile, collections
from concurrent.futures import ThreadPoolExecutor
STEP = os.path.abspath(sys.argv[1]); N = int(sys.argv[2]) if len(sys.argv) > 2 else 3
NAMES = ['beta', 'gamma', 'delta', 'eps'][:N]
B = chr(96)
def c(s): return B + s + B
PLAN = "\n".join([
"---", "status: active", "lane: normal", "---", "# Walk plan", "",
"## Goal", "- outcome: walk", "- requirements:", "  - R1: walk | acceptance: " + c("test -d .") + " | source: fixture", "",
"## Phases and Verification", "- approach: independent phases",
"- phase_slug: " + c("alpha"), "  status: done", "  - goal: R1 | depends_on: none", "  - proof: unit " + c("test -d .")] +
sum([["- phase_slug: " + c(n), "  status: planned", "  - goal: R1 | depends_on: none", "  - proof: unit " + c("test -d .")] for n in NAMES], []) + [
"", "## Log",
"- 2026-01-01T00:00:00Z — alpha — start — phase alpha started",
"- 2026-01-01T00:01:00Z — alpha — decision — baseline: 0123abcd test -d . rc=0",
"- 2026-01-01T00:02:00Z — alpha/T1 — done — check rc=0", "",
"## Validation", "",
"- 2026-01-01T00:03:00Z — phase " + c("alpha") + " — verdict: APPROVED — mode: gate",
"  - " + c("test -d .") + " — rc=0", "  - judge: same-session", "  - judge_model: fixture", "  - judged_sha: 0123abcd", "",
"## Current State and Next Action", "- active_phase: alpha", "- lifecycle_status: done", "- blockers: none", "- open_items: none", "- exact_next_action: start a phase", ""])
def entry(ph, verdict):
    return "- phase " + c(ph) + " — verdict: " + verdict + " — mode: gate\n  - " + c("test -d .") + " — rc=0\n  - judge: same-session\n  - judge_model: fixture\n  - judged_sha: 0123abcd\n"
def key(text):
    st = dict(re.findall(r"- phase_slug: " + B + r"(\w+)" + B + r"\n  status: (\S+)", text))
    cs = dict(re.findall(r"^- (active_phase|lifecycle_status|blockers): (.*)$", text, re.M))
    val = text.split('## Validation')[1].split('## Current State')[0]
    lv = {}
    for ph, v in re.findall(r"^- .*phase " + B + r"(\w+)" + B + r" — verdict: (\w+)", val, re.M): lv[ph] = v
    return (tuple(st[n] for n in NAMES), cs['active_phase'], cs['lifecycle_status'], cs['blockers'] == 'none', tuple(lv.get(n, '-')[:3] for n in NAMES))
ACTIONS = []
for n in NAMES:
    ACTIONS += [('start', n, None, None), ('gate', n, 'APPROVED', 'none'), ('gate', n, 'APPROVED', None), ('gate', n, 'REQUEST_CHANGES', 'b1'), ('close', n, None, None), ('close', n, None, 'none')]
tmp = tempfile.mkdtemp(prefix='walk.')
cnt = [0]
def run(text, act):
    cmd, ph, verdict, bl = act
    cnt[0] += 1
    d = tempfile.mkdtemp(dir=tmp); p = os.path.join(d, 'p.md')
    open(p, 'w').write(text)
    args = ['bash', STEP, cmd, ph]
    inp = None
    if cmd == 'gate': args += ['--entry', '-']; inp = entry(ph, verdict)
    if bl: args += ['--blockers', bl]
    args += ['--next', 'walk', p]
    r = subprocess.run(args, input=inp, capture_output=True, text=True)
    out = open(p).read()
    left = [f for f in os.listdir(d) if f != 'p.md']
    return act, r.returncode, out, left
start = PLAN; seen = {key(start): start}; edges = collections.defaultdict(list); parent = {key(start): None}
queue = [key(start)]; bad = []
with ThreadPoolExecutor(8) as ex:
    while queue:
        k = queue.pop(0); text = seen[k]
        for act, rc, out, left in ex.map(lambda a: run(text, a), ACTIONS):
            if left: bad.append(('temp file left', k, act))
            if rc != 0:
                if out != text: bad.append(('plan changed on refusal', k, act))
                if rc != 1: bad.append(('rc %d' % rc, k, act))
                continue
            k2 = key(out)
            sts = dict(zip(NAMES, k2[0])); sts['alpha'] = 'done'
            if sts.get(k2[1]) != k2[2]: bad.append(('Current State disagrees with the active phase', k2, act))
            if sum(1 for s in k2[0] if s == 'in-progress') > 1: bad.append(('two phases in-progress', k2, act))
            edges[k].append((act, k2))
            if k2 not in seen: seen[k2] = out; parent[k2] = (k, act); queue.append(k2)
goal = {k for k in seen if all(s == 'done' for s in k[0])}
ok = set(goal); changed = True
while changed:
    changed = False
    for k in seen:
        if k not in ok and any(k2 in ok for _, k2 in edges[k]): ok.add(k); changed = True
stuck = [k for k in seen if k not in ok]
def path(k):
    p = []
    while parent[k]: k0, act = parent[k]; p.append(' '.join(str(x) for x in act if x)); k = k0
    return ' ; '.join(reversed(p))
print('states %d, calls %d, goal states %d, stuck states %d, other violations %d' % (len(seen), cnt[0], len(goal), len(stuck), len(bad)))
for k in stuck[:5]: print('STUCK', k, '<=', path(k))
for b in bad[:8]: print('BAD', b)
import shutil; shutil.rmtree(tmp, ignore_errors=True)
sys.exit(1 if stuck or bad or not goal else 0)

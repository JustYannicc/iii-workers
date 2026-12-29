# Breaks each condition of the rule once. The tests have to go red every time.
#   python3 breaks.py SHARD OF     from workers/watch
import re, subprocess, sys
S = 'src/short-gaps.ts'; G = 'src/gap-limits.ts'; C = 'src/capture-format.ts'; H = 'src/history.ts'; P = 'src/prepare-capacity.ts'; A = 'src/week-alone.ts'
B = [
 ('places of the routes', C, 'routes.map((_, i) => i),', 'routes.map((r) => replayPosition(r) ?? 0),'),
 ('waits of a stored minute', C, 'waits: stored && patterns.get(stored)?.waits,', ''),
 ('next capture due', G, '(resetAt ?? 0) <= nextDue(readAt)', '(resetAt ?? 0) <= readAt + minute'),
 ('end of a limit', G, '(resetAt ?? 0) <= nextDue(readAt)', '(resetAt ?? 0) > 0'),
 ('empty limit', G, ' || remaining === 0', ' || remaining < 0'),
 ('reserve', G, 'limit.fell > most', 'limit.fell > most * 100'),
 ('same plans', G, 'if (!samePlans(own, later))', 'if (!samePlans(own, own))'),
 ('date that fits', G, ': next.resetAt === resetAt;', ': true;'),
 ('first date', G, 'next.resetAt - periodMs <= last.observedAt + RESET_LEAD_MS', 'next.resetAt > 0'),
 ('balance that rose', G, 'goesOn && next.remaining <= last.remaining', 'goesOn'),
 ('length', S, 'const longestGap = LONGEST_CARRIED_MS;', 'const longestGap = 30 * LONGEST_CARRIED_MS;'),
 ('week', S, '!weeks.some((week) => before.at >= week.from && after.at < week.to)', 'weeks.length === 0'),
 ('every account read', S, 's.provider !== provider || s.read', 's.provider !== provider || s.model !== ""'),
 ('age', S, 'at - carriedAge', 'at - 100 * carriedAge'),
 ('failed capture', S, 'return row.unavailable === true ? [{ from: i, to: i }] : [];', 'return [];'),
 ('others in a minute', S, 'const others = row?.routes.filter((r) => !providers.has(r.provider)) ?? [];', 'const others = row?.routes.slice(0, 0) ?? [];'),
 ('stored for deltas', H, 'const readings = asStored(all);', 'const readings = all;'),
 ('stored for others', H, 'const own = asStored(readings, provider);', 'const own = readings;'),
 ('stored for the replay', P, 'asStored(view.closed, name).filter(', 'view.closed.filter('),
]
shard, of = map(int, sys.argv[1:3]); missed = []
def red():
    run = subprocess.run(['../../node_modules/.bin/vitest', 'run', '--config', '../../vitest.config.ts', 'tests/short-gaps.test.ts', 'tests/apart-accounts.test.ts'], capture_output=True, text=True)
    out = re.sub(r'\x1b\[[0-9;]*m', '', run.stdout)
    return re.search(r'Tests .*', out), {re.sub(r'\s+\d+ms$', '', l.strip()) for l in out.split('\n') if l.strip().startswith('×')}
# A test that is red anyway notices nothing.
summary, before = red(); print('unbroken:', summary and summary[0], before, flush=True)
if before or not summary: sys.exit(2)
for n, (name, path, old, new) in enumerate(B):
    if n % of != shard: continue
    text = open(path).read()
    if text.count(old) < 1: print('NOT FOUND', name); missed.append(name); continue
    open(path, 'w').write(text.replace(old, new))
    _, own = red()
    open(path, 'w').write(text)
    print(('noticed ' if own else 'MISSED  ') + name, len(own), sorted(own)[:3], flush=True)
    if not own: missed.append(name)
print('END missed', missed); sys.exit(1 if missed else 0)

# Breaks each condition of the rule once. The tests have to go red every time.
#   python3 breaks.py SHARD OF     from workers/watch
import subprocess, sys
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
 ('older answer', G, 'next.observedAt < last.observedAt', 'next.observedAt < 0'),
 ('length', S, 'const longestGap = LONGEST_CARRIED_MS;', 'const longestGap = 30 * LONGEST_CARRIED_MS;'),
 ('week', S, '!weeks.some((week) => before.at >= week.from && after.at < week.to)', 'weeks.length === 0'),
 ('hold', S, '(s.connected && s.hold === undefined)', 's.connected'),
 ('signed out', S, '(s.connected && s.hold === undefined)', 's.hold === undefined'),
 ('unread', S, 'unreadAccounts(row, provider).size === 0', 'true'),
 ('age', S, 'at - carriedAge', 'at - 100 * carriedAge'),
 ('failed capture', S, 'return row.unavailable === true ? [{ from: i, to: i }] : [];', 'return [];'),
 ('others in a minute', S, 'const others = row?.routes.filter((r) => !providers.has(r.provider)) ?? [];', 'const others = row?.routes.slice(0, 0) ?? [];'),
 ('stored for deltas', H, 'const readings = asStored(all);', 'const readings = all;'),
 ('stored for others', H, 'const own = asStored(readings, provider);', 'const own = readings;'),
 ('stored for the replay', P, 'asStored(view.closed, name).filter(', 'view.closed.filter('),
 ('confirms nothing', A, 'if (!isFilled(row)) {', 'if (row.at > 0) {'),
 ('keeps it known', A, 'level.observedAt = observedAt;', 'void observedAt;'),
]
shard, of = map(int, sys.argv[1:3]); missed = []
for n, (name, path, old, new) in enumerate(B):
    if n % of != shard: continue
    text = open(path).read()
    if text.count(old) < 1: print('NOT FOUND', name); missed.append(name); continue
    open(path, 'w').write(text.replace(old, new))
    run = subprocess.run(['../../node_modules/.bin/vitest', 'run', '--config', '../../vitest.config.ts', 'tests/short-gaps.test.ts', 'tests/apart-accounts.test.ts'], capture_output=True, text=True)
    open(path, 'w').write(text)
    red = [l.strip()[:120] for l in run.stdout.split('\n') if '×' in l]
    print(('noticed ' if red else 'MISSED  ') + name, len(red), red[:3], flush=True)
    if not red: missed.append(name)
print('END missed', missed); sys.exit(1 if missed else 0)

# Takes one piece of the fix out at a time: the named tests have to fail then.
import re, subprocess, sys
P = 'src/page/'
PIECES = [
    ('a submodule is staged as on disk', P + 'commit-conflicts.ts', ".filter((path) => !asStaged.has(path))", "", 'test/commit-conflicts.test.ts'),
    ('the short name of the branch', P + 'push.ts', "['symbolic-ref', 'HEAD']", "['symbolic-ref', '--short', 'HEAD']", 'test/push.test.ts'),
    ('an unknown upstream is replaced', P + 'push.ts', "up === null && followed === '',", "up === null,", 'test/push.test.ts'),
    ('Commit and Push goes elsewhere without a word', P + 'push.ts', "target.unfetched || ", "", 'test/push.test.ts'),
    ('nothing to commit is not explained', P + 'git-actions.ts', "if (operation === 'git commit' && ", "if (false && ", 'test/commit-conflicts.test.ts'),
    ('no Conflicts group', P + 'CommitView.tsx', "{ id: 'conflicts', label: 'Conflicts', entries: scm.changes.filter(isConflicted) },", "", P + '__tests__/commit-view.test.tsx'),
    ('Revert commit asks nobody', P + 'HistoryView.tsx', "await refuseUnderAgents(host, root ?? '')", "", P + '__tests__/history-view.test.tsx'),
    ('no second look after the fetch', P + 'worktrees.ts', "    await ready()\n", "", 'test/working-chats.test.ts'),
    ('everything ticked is staged', P + 'commit-staging.ts', "plan.stage.filter((path) => !settled(path))", "plan.stage", 'test/commit-conflicts.test.ts'),
]
bad = []
for name, path, piece, instead, test in PIECES:
    own = open(path).read()
    if own.count(piece) != 1: sys.exit(f'{name}: found {own.count(piece)} times')
    open(path, 'w').write(own.replace(piece, instead))
    out = subprocess.run(['pnpm', 'exec', 'vitest', 'run', test], capture_output=True, text=True)
    open(path, 'w').write(own)
    text = re.sub(r'\x1b\[[0-9;]*m', '', out.stdout + out.stderr)
    fails = sorted(set(re.findall(r'^ FAIL  (.*)$', text, re.M)))
    print(('red   ' if out.returncode else 'GREEN ') + name, *fails, sep='\n         ')
    if not out.returncode or not fails: bad.append(name)
sys.exit(f'no test noticed: {bad}' if bad else 0)

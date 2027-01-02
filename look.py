#!/usr/bin/env python3
"""look.py before FILE | after FILE: did state, kanban and the schedules keep everything over an update? Only reads."""
import argparse, concurrent.futures as cf, hashlib, json, os, subprocess, sys
a = argparse.ArgumentParser(); a.add_argument('when', choices=['before', 'after']); a.add_argument('file')
a.add_argument('--iii', default='iii'); a.add_argument('--engine', default='ws://127.0.0.1:49134'); o = a.parse_args()
READS = {'state::list_groups', 'state::list_keys', 'kanban::board::get', 'kanban::ticket::list', 'cron::schedules::list', 'configuration::get'}
BUILT_IN = {'data_path': 'data/kanban', 'id_prefix': 'KAN', 'default_status': 'backlog', 'done_status': 'done', 'canceled_status': 'canceled',
            'columns': [{'id': i, 'label': l} for i, l in (('backlog', 'Backlog'), ('todo', 'To do'), ('in_progress', 'In progress'), ('in_review', 'In review'), ('done', 'Done'), ('canceled', 'Canceled'))],
            'priorities': ['low', 'medium', 'high', 'urgent'], 'agents_path': 'agents', 'dispatch': []}


def call(fn, data):
    assert fn in READS, fn
    p = subprocess.run([o.iii, '--no-update-check', 'call', '--engine', o.engine, fn, '--json', json.dumps(data)], capture_output=True, text=True, timeout=60)
    if p.returncode:
        print(f'COULD NOT READ {fn}: {(p.stderr or p.stdout).strip()[:200]}'); sys.exit(2)
    return json.loads(p.stdout)


def rows(r, name):
    return r.get(name, []) if isinstance(r, dict) else r


def mark(x):
    return hashlib.sha256(json.dumps(x, sort_keys=True).encode()).hexdigest()[:16]


def look():
    groups = rows(call('state::list_groups', {}), 'groups')
    with cf.ThreadPoolExecutor(4) as ex:
        keys = dict(zip(groups, ex.map(lambda g: sorted(rows(call('state::list_keys', {'scope': g}), 'keys')), groups)))
    board = call('kanban::board::get', {})
    cards = rows(call('kanban::ticket::list', {'limit': 500}), 'tickets')
    plans = rows(call('cron::schedules::list', {}), 'schedules')
    return {'state': keys, 'board': {k: board.get(k) for k in ('version', 'board_file') if k in board} | {'columns': [c.get('id') for c in board.get('columns', [])]},
            'cards': {c.get('key') or c['id']: mark([c.get('title'), c.get('status'), c.get('description'), c.get('priority'), c.get('labels')]) for c in cards},
            'schedules': {s['id']: mark([s.get('name'), s.get('expression'), s.get('enabled'), s.get('target')]) for s in plans}}


def settings():
    r = call('configuration::get', {'id': 'default-kanban', 'raw': True}); v = r.get('value', r)
    diff = {k: v.get(k) for k in BUILT_IN if v.get(k, BUILT_IN[k] if k in ('dispatch', 'canceled_status') else None) != BUILT_IN[k]}
    more = sorted(set(v) - set(BUILT_IN))
    print('kanban\'s settings: ' + ('the same as 0.3.1\'s built-in ones' if not diff else 'DIFFERENT from 0.3.1\'s built-in ones: ' + json.dumps(diff)[:400]) + (f'; fields 0.3.1 does not know: {more}' if more else ''))


now = look()
print(f"state: {len(now['state'])} groups, {sum(map(len, now['state'].values()))} keys | kanban: {len(now['cards'])} cards, {len(now['board']['columns'])} columns | schedules: {len(now['schedules'])}")
settings()
if o.when == 'before':
    fd = os.open(o.file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f: json.dump(now, f)
    print('kept in', o.file); sys.exit(0)
was = json.load(open(o.file)); red = []
gone = sorted(set(was['state']) - set(now['state']))
if gone: red.append(f'state: {len(gone)} groups are missing: ' + ', '.join(g[:60] for g in gone[:10]))
less = {g: len(set(k) - set(now['state'].get(g, []))) for g, k in was['state'].items() if g not in gone and set(k) - set(now['state'].get(g, []))}
if less: print('only to look at, keys that are no longer there: ' + ', '.join(f'{g[:60]} {n} of {len(was["state"][g])}' for g, n in sorted(less.items(), key=lambda x: -x[1])[:10]))
for what in ('cards', 'schedules'):
    lost = sorted(set(was[what]) - set(now[what])); other = [k for k in was[what] if k in now[what] and was[what][k] != now[what][k]]
    if lost: red.append(f'{what}: {len(lost)} missing: ' + ', '.join(lost[:10]))
    if other: print(f'only to look at, {what} that changed: ' + ', '.join(other[:10]))
if was['board'] != now['board']: red.append(f"board: {was['board']} -> {now['board']}")
for r in red: print('RED ', r)
print('RED: something is missing, see above' if red else 'GREEN: every group, card and schedule is still there'); sys.exit(1 if red else 0)

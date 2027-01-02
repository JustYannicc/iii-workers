#!/usr/bin/env python3
"""The way back of state, kanban and context-manager, on an engine of its own with made-up data, all phases on ONE data folder:
1 old writes, 2 new reads and writes, 3 OLD AGAIN reads 1 and 2 and writes, 4 new again, killed right after its writes, 5 old reads that.
The old state and kanban are iii's packages, the new ones a bare program. WITHOUT_DEFAULTS=1 leaves the package's default settings out."""
import hashlib, json, os, pathlib, shutil, signal, subprocess, sys, time

H = pathlib.Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18634
assert PORT not in (49134, 3113)
URL = f'ws://127.0.0.1:{PORT}'
RUN = H / 'run'
W = ['state', 'kanban', 'context-manager']
STAYS = ['cron']                      # the same program in every phase: it reserves a private area in state
ENV = {'PATH': '/usr/bin:/bin', 'HOME': str(RUN / 'home'), 'TMPDIR': str(RUN / 'tmp'), 'LANG': 'C.UTF-8', 'III_TELEMETRY_ENABLED': 'false', 'DO_NOT_TRACK': '1',
       'XDG_RUNTIME_DIR': str(RUN / 'tmp')}
III = str(H / 'iii')   # a copy in this folder, so that ours() sees the engine too
shutil.copy2(os.path.realpath(os.environ['III_ENGINE_BIN']), III)
good, bad = [], []


def check(name, ok, more=''):
    (good if ok else bad).append(name)
    print(('ok   ' if ok else 'RED  ') + name + (f'  {more}' if more and not ok else ''), flush=True)


def call(fn, data, fail=False):
    p = subprocess.run([III, '--no-update-check', 'call', '--engine', URL, fn, '--json', json.dumps(data)], env=ENV, capture_output=True, text=True, timeout=30)
    if p.returncode:
        if fail:
            return None
        raise RuntimeError(f'{fn}: {(p.stderr or p.stdout)[-600:]}')
    return json.loads(p.stdout) if p.stdout.strip() else None


# What the packages bring as default settings; an entry with path:// has none of its own.
DEFAULTS = {
    'state': {'adapter': {'name': 'kv', 'config': {'store_method': 'file_based'}}},
    'kanban': {'agents_path': 'agents', 'canceled_status': 'canceled', 'data_path': 'data/kanban', 'default_status': 'backlog', 'done_status': 'done', 'id_prefix': 'KAN',
               'columns': [{'id': i, 'label': l} for i, l in (('backlog', 'Backlog'), ('todo', 'To do'), ('in_progress', 'In progress'), ('in_review', 'In review'),
                                                              ('done', 'Done'), ('canceled', 'Canceled'))],
               'priorities': ['low', 'medium', 'high', 'urgent']},
}
RELEASE = {'state': '0.24.6', 'kanban': '0.3.1'}
WRITE_DEFAULTS = os.environ.get('WITHOUT_DEFAULTS') != '1'


def compose(which):
    """The old state and kanban are packages, everything else is a program in workers/NAME and nothing beside it."""
    t = f'namespace: default\nstartup_timeout: 2m\nstop_timeout: 10s\nengine:\n  url: {URL}\ncontainers:\n'
    for w in W + STAYS:
        t += f'  {w}:\n'
        if which == 'old' and w in RELEASE:
            t += f'    worker: package://{w}\n    version: "{RELEASE[w]}"\n    working_dir: .\n'
        else:
            d = RUN / 'project/workers' / w
            d.mkdir(parents=True, exist_ok=True)
            (d / w).unlink(missing_ok=True)
            shutil.copy2(H / (which if w in W else 'new') / w, d / w)
            t += f'    worker: path://./workers/{w}\n    working_dir: .\n    scripts:\n      run: workers/{w}/{w}\n'
            if w in DEFAULTS and WRITE_DEFAULTS:
                t += f'    config_override: {json.dumps(DEFAULTS[w])}\n'
        t += '    environment:\n      RUST_LOG: info\n      III_TELEMETRY_ENABLED: "false"\n'
    (RUN / 'project' / 'worker-compose.yaml').write_text(t)


def up(which):
    compose(which)
    log = open(RUN / f'compose-{which}-{time.time():.0f}.log', 'w')
    p = subprocess.Popen([III, '--no-update-check', 'compose', '--up', '-f', str(RUN / 'project/worker-compose.yaml')], cwd=RUN / 'project', env=ENV,
                         stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
    for _ in range(120):
        time.sleep(0.5)
        if p.poll() is not None:
            break
        if all(call(f, d, fail=True) is not None for f, d in (('state::list_groups', {}), ('kanban::board::get', {}), ('cron::schedules::list', {}))):
            exe = {w: running(w) for w in W}
            new = {w: digest(H / 'new' / w) for w in W}
            check(f'{which}: its own programs run', all(exe[w] and (digest(exe[w]) == new[w]) == (which == 'new') for w in W), str(exe))
            return p
    print(pathlib.Path(log.name).read_text()[-3000:])
    down(p)
    sys.exit(f'{which} did not come up')


def digest(f):
    return hashlib.sha256(pathlib.Path(f).read_bytes()).hexdigest()


def ours():
    out = []
    for d in pathlib.Path('/proc').iterdir():
        if d.name.isdigit():
            try:
                e = os.readlink(d / 'exe')
            except OSError:
                continue
            if e.startswith(str(H) + '/'):
                out.append((int(d.name), e.removesuffix(' (deleted)')))
    return out


def running(w):
    return next((e for _, e in ours() if e.endswith('/' + w)), None)


def down(p, hard=False):
    """Only our own: programs started from this folder."""
    if hard:
        for pid, _ in ours():
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    else:
        p.send_signal(signal.SIGINT)
    for _ in range(60):
        if p.poll() is not None and not ours():
            return
        time.sleep(0.5)
    for pid, _ in ours():
        os.kill(pid, signal.SIGKILL)
    check('stops by itself within 30 s', False)


# ---- state
VALUES = {
    'text': 'plain', 'empty': '', 'umlauts': 'Zürich ⚡ 漢字 👩‍🚀 \u2028 "quoted" \\ back', 'zero': 0, 'big': 9007199254740991, 'negative': -42, 'float': 0.1,
    'yes': True, 'null': None, 'list': [1, 'two', None, {'three': [3]}], 'deep': {'a': {'b': {'c': [{'d': 'e'}]}}}, 'long': 'x' * 100_000,
    'keys': {'with space': 1, 'dots.and/slashes': 2, '': 3},
}


def dump_state():
    groups = call('state::list_groups', {})
    names = groups.get('groups', groups) if isinstance(groups, dict) else groups
    names = [n if isinstance(n, str) else n.get('id') or n.get('scope') for n in names]
    out = {}
    for s in sorted(n for n in names if n.startswith('wb-')):
        keys = call('state::list_keys', {'scope': s})
        keys = keys.get('keys', keys) if isinstance(keys, dict) else keys
        keys = [k if isinstance(k, str) else k.get('key') for k in keys]
        out[s] = {k: call('state::get', {'scope': s, 'key': k}) for k in sorted(keys)}
    return out


def write_state(phase):
    for k, v in VALUES.items():
        call('state::set', {'scope': f'wb-{phase}', 'key': k, 'value': v})
    for i in range(25):
        call('state::set', {'scope': 'wb-shared', 'key': f'{phase}-{i:02}', 'value': {'phase': phase, 'i': i}})
    # a row of its own that every phase changes
    call('state::set', {'scope': 'wb-shared', 'key': 'changed-by-all', 'value': {'last': phase}})
    call('state::set', {'scope': 'wb/odd scope:ü', 'key': 'a/b c', 'value': phase}, fail=True)
    call('state::delete', {'scope': 'wb-shared', 'key': f'{phase}-24'})


# ---- kanban
def board_files():
    d = next((p.parent for p in (RUN).rglob('board.json')), None)
    return d, {f.name: json.loads(f.read_text()) for f in sorted(d.glob('*.json'))} if d else {}


def tickets():
    r = call('kanban::ticket::list', {'limit': 500})
    return {t['key'] if 'key' in t else t['id']: t for t in r.get('tickets', r if isinstance(r, list) else [])}


def write_kanban(phase):
    made = []
    for i in range(4):
        t = call('kanban::ticket::create', {'title': f'{phase} ticket {i} ü⚡', 'description': f'Made by {phase}\n\n- [ ] one\n- [x] two', 'priority': 'high', 'labels': [phase, 'shared']})
        t = t.get('ticket', t)
        made.append(t['key'] if 'key' in t else t['id'])
    call('kanban::comment::create', {'ticket_id': made[0], 'body': f'A comment by {phase}'})
    call('kanban::ticket::update', {'id': made[1], 'title': f'{phase} renamed'})
    call('kanban::ticket::move', {'id': made[2], 'status': 'in_progress'})
    call('kanban::release::create', {'name': f'{phase} release'})
    call('kanban::project::create', {'name': f'{phase} project'})
    call('kanban::ticket::delete', {'id': made[3]})
    return made


# ---- context-manager: it keeps settings and short-lived locks (leases), no content
CM = 'default-context-manager'   # NAMESPACE-WORKER


def settings():
    for _ in range(120):
        r = call('configuration::get', {'id': CM}, fail=True)
        if r is not None:
            return r.get('value', r)
        time.sleep(0.5)
    raise RuntimeError(f'no settings {CM} after 60 s; there are: ' + json.dumps(call('configuration::list', {}, fail=True))[:1500])


def write_settings(step):
    value = dict(settings())
    value['tail_turns'] = 3 + step
    call('configuration::set', {'id': CM, 'value': value})


def write_schedules(phase):
    # Once a year and paused: it must never run here.
    call('cron::schedules::create', {'name': f'{phase} schedule ü', 'expression': '0 0 3 1 1 *', 'timezone': 'Europe/Zurich', 'enabled': False,
                                     'target': {'function_id': 'state::get', 'input': {'scope': 'wb-shared', 'key': phase}}})


def schedules():
    rows = call('cron::schedules::list', {})
    rows = rows.get('schedules', rows) if isinstance(rows, dict) else rows
    return {r['id']: {k: v for k, v in r.items() if 'next' not in k} for r in rows if r.get('name')}


def claims():
    """What workers reserved for themselves, as it stands on disk (no function shows it)."""
    return {str(f.relative_to(RUN)): digest(f) for f in RUN.rglob('*') if f.is_file() and '__state_private_namespaces' in f.name}


def steady(x):
    """Without what a worker counts anew on each read."""
    if isinstance(x, dict):
        return {k: steady(v) for k, v in x.items() if k not in ('now', 'generated_at', 'age', 'revision')}
    return [steady(v) for v in x] if isinstance(x, list) else x


def snapshot():
    return {'state': dump_state(), 'kanban': steady(tickets()), 'board': steady(board_files()[1].get('board.json', {})),
            'settings': settings(), 'claims': claims(),
            'cron (private rows in state)': schedules()}


def differences(b, a, at=''):
    if isinstance(b, dict) and isinstance(a, dict):
        out = [f'{at}/{k} is gone' for k in b if k not in a]
        for k in b:
            if k in a:
                out += differences(b[k], a[k], f'{at}/{k}')
        return out
    if isinstance(b, list) and isinstance(a, list) and len(a) == len(b):
        return [x for i, (p, q) in enumerate(zip(b, a)) for x in differences(p, q, f'{at}[{i}]')]
    return [] if b == a else [f'{at}: {json.dumps(b)[:80]} -> {json.dumps(a)[:80]}']


def same(title, before, after):
    for k in before:
        b, a = before[k], after[k]
        n = sum(len(v) for v in b.values()) if k == 'state' else len(b)
        d = differences(b, a)
        check(f'{title}: {k} is all there ({n} entries)', n > 0 and not d, ' | '.join(d[:8]) or 'nothing there to compare')
        if not d and a != b:
            print('       and this is new there:', json.dumps([x for x in differences(a, b)][:6])[:400])


shutil.rmtree(RUN, ignore_errors=True)
for d in ('project', 'home', 'tmp'):
    (RUN / d).mkdir(parents=True)
t0 = time.time()
version = {}
for step, (which, name, hard) in enumerate([('old', 'one', False), ('new', 'two', False), ('old', 'three', False), ('new', 'four', True), ('old', 'five', False)]):
    print(f'-- {name}: {which}', flush=True)
    p = up(which)
    try:
        if step:
            same(f'{which} reads what the one before left', last, snapshot())
        if name != 'five':
            for part, work in (('state', lambda: write_state(name)), ('kanban', lambda: write_kanban(name)), ('settings', lambda: write_settings(step)), ('schedules', lambda: write_schedules(name))):
                try:
                    work()
                except Exception as e:
                    check(f'{name}: writes its {part}', False, str(e)[-600:])
            # Written out: state saves its files at an interval. Before a kill that has to have happened.
            time.sleep(6)
            for _ in range(30):
                if claims():
                    break
                time.sleep(0.5)
        last = snapshot()
        version[name] = board_files()[1].get('board.json', {}).get('version')
    except Exception as e:
        check(f'{name}: no error', False, str(e)[-500:])
        down(p)
        break
    down(p, hard)
check('kanban: the board keeps its version number', len(set(version.values())) == 1 and None not in version.values(), str(version))
d, files = board_files()
cm = [str(f.relative_to(RUN)) for f in RUN.rglob('*') if f.is_file() and ('lease' in str(f) or 'context-manager' in str(f))]
print('files of context-manager:', cm)
check('kanban: no copy of an older format was made', d is not None and not list(d.glob('board.v*.json')), str(list(files)))
errors = [l for f in RUN.glob('compose-*.log') for l in f.read_text().splitlines() if any(x in l for x in ('panicked', 'corrupt', 'could not read', 'refus')) and 'refused' not in l]
check('no panic or unreadable file in the logs', not errors, ' | '.join(errors[:3]))
print(f'\n{len(good)} good, {len(bad)} red, {time.time() - t0:.0f} s')
sys.exit(bool(bad))

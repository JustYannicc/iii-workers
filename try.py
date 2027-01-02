#!/usr/bin/env python3
"""The pages of state and kanban in a console that keeps no copies of lists yet. Own engine, made-up data."""
import json, os, pathlib, shutil, signal, subprocess, sys, time
H = pathlib.Path(__file__).resolve().parent; B = pathlib.Path(os.environ['PROGRAMS']); RUN = H / 'run'
PORT, WEB = 18734, 18735
URL = f'ws://127.0.0.1:{PORT}'; III = os.environ['III_ENGINE_BIN']
ADE = B / 'ade'
ENV = {'PATH': '/usr/bin:/bin', 'HOME': str(RUN / 'home'), 'TMPDIR': str(RUN / 'tmp'), 'LANG': 'C.UTF-8', 'III_TELEMETRY_ENABLED': 'false', 'DO_NOT_TRACK': '1', 'XDG_RUNTIME_DIR': str(RUN / 'tmp')}
shutil.rmtree(RUN, ignore_errors=True)
for d in ('home', 'tmp', 'project/workers'): (RUN / d).mkdir(parents=True)
DEFAULTS = {
    'state': {'adapter': {'name': 'kv', 'config': {'store_method': 'file_based'}}},
    'kanban': {'agents_path': 'agents', 'canceled_status': 'canceled', 'data_path': 'data/kanban', 'default_status': 'backlog', 'done_status': 'done', 'id_prefix': 'KAN',
               'columns': [{'id': i, 'label': l} for i, l in (('backlog', 'Backlog'), ('todo', 'To do'), ('in_progress', 'In progress'), ('in_review', 'In review'),
                                                              ('done', 'Done'), ('canceled', 'Canceled'))],
               'priorities': ['low', 'medium', 'high', 'urgent']},
}
DEF = DEFAULTS
DEF['ade'] = {'http_host': '127.0.0.1', 'http_port': WEB, 'http_port_up_to': WEB}
t = f'namespace: page-try\nstartup_timeout: 2m\nstop_timeout: 10s\nengine:\n  url: {URL}\ncontainers:\n'
for w, f in (('state', B / 'state'), ('kanban', B / 'kanban'), ('ade', ADE)):
    d = RUN / 'project/workers' / w; d.mkdir(); shutil.copy2(f, d / w); (d / w).chmod(0o700)
    t += f'  {w}:\n    worker: path://./workers/{w}\n    working_dir: .\n    scripts:\n      run: workers/{w}/{w}\n    config_override: {json.dumps(DEF[w])}\n'
    t += '    environment:\n      RUST_LOG: info\n      III_TELEMETRY_ENABLED: "false"\n      III_CONSOLE_ONBOARDING_AUTO_OPEN: "false"\n'
(RUN / 'project/worker-compose.yaml').write_text(t)
def call(fn, data, fail=False):
    p = subprocess.run([III, '--no-update-check', 'call', '--engine', URL, fn, '--json', json.dumps(data)], env=ENV, capture_output=True, text=True, timeout=30)
    if p.returncode and fail: return None
    if p.returncode: raise RuntimeError(fn + (p.stderr or p.stdout)[-500:])
    return json.loads(p.stdout) if p.stdout.strip() else {}
log = open(RUN / 'compose.log', 'w')
p = subprocess.Popen([III, '--no-update-check', 'compose', '--up', '-f', str(RUN / 'project/worker-compose.yaml')], cwd=RUN / 'project', env=ENV, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
rc = 1
try:
    for _ in range(120):
        time.sleep(.5)
        if p.poll() is not None: break
        if call('state::list_groups', {}, True) is not None and call('kanban::board::get', {}, True) is not None and subprocess.run(['curl', '-sf', '-o', '/dev/null', f'http://127.0.0.1:{WEB}/']).returncode == 0: break
    else: pass
    if p.poll() is not None: sys.exit((RUN / 'compose.log').read_text()[-3000:])
    for s in ('orders', 'customers'):
        for k in ('a-1', 'a-2'): call('state::set', {'scope': s, 'key': k, 'value': {'made': 'up'}})
    for x in ('Paint the fence', 'Buy blue paint'): call('kanban::ticket::create', {'title': x})
    e = dict(os.environ, III=III, ENGINE=URL, WEB=f'http://127.0.0.1:{WEB}/', CALLENV=json.dumps(ENV), III_ENGINE_WS_URL=URL, III_URL=URL)
    rc = subprocess.run(['node', str(H / 'look.mjs'), os.environ['PICTURES']], env=e, cwd=os.environ['WEB_DIR']).returncode
finally:
    print('--- compose, its last lines'); print((RUN / 'compose.log').read_text()[-2500:])
    os.killpg(p.pid, signal.SIGTERM)
    try: p.wait(20)
    except subprocess.TimeoutExpired: os.killpg(p.pid, signal.SIGKILL)
    for d in pathlib.Path('/proc').iterdir():
        if d.name.isdigit():
            try: x = os.readlink(d / 'exe')
            except OSError: continue
            if x.startswith(str(RUN) + '/'): os.kill(int(d.name), signal.SIGTERM)
sys.exit(rc)

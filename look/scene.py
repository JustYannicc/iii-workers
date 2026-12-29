"""Made-up scene: one schedule that keeps its chat and starts each run fresh, and two chats beside it."""
import json, os, subprocess, sys, time
W = os.path.dirname(os.path.abspath(__file__)); TREE = os.environ['TREE']
def call(fn, **payload):
    r = subprocess.run([W + '/scratch', 'call', fn, json.dumps(payload)], cwd=TREE, capture_output=True, text=True, timeout=60)
    if r.returncode: sys.exit(f'{fn}: ' + (r.stderr or r.stdout).strip()[-400:])
    return json.loads(r.stdout or 'null')
MODEL = {'model': 'gpt-6.3-astra', 'provider': 'openai', 'options': {'functions': {'allow': ['*']}}}
for text in ('Plan the garden for spring', 'Order new seeds'): call('harness::send', message=text, **MODEL)
model = next(m['id'] for m in call('cron::schedules::agents')['models'] if m['id'].endswith('gpt-6.3-astra'))
def make(name, each_run):
    agent = {'prompt': 'Do the morning round and tell me what needs water.', 'model': model, **({'each_run': each_run} if each_run else {})}
    return call('cron::schedules::create', name=name, expression='0 0 0 1 1 *', target={'agent': agent})['schedule']['id']
def run(i):
    rid = call('cron::schedules::run', id=i)['run']['id']
    for _ in range(90):
        time.sleep(1); r = next((r for r in call('cron::runs::list', id=i)['runs'] if r['id'] == rid), {})
        if r.get('status') not in (None, 'running'): return r
    sys.exit('never over')
def said(sid):
    out = []
    for m in call('session::messages', session_id=sid)['messages']:
        m = m.get('message') or {}; c = m.get('content')
        if m.get('role') == 'assistant': out.append(c if isinstance(c, str) else ''.join(p.get('text', '') for p in c or []))
    return out
bad = 0
def ok(name, yes, seen):
    global bad; bad += not yes; print('ok   ' if yes else 'FAIL ', name, seen, flush=True)
fresh, same = make('Morning round', 'fresh_session'), make('Evening round', None)
for i, want in ((fresh, 'the first round I see'), (same, '1 earlier round')):
    a, b = run(i), run(i)
    ok('both runs went through', a['status'] == b['status'] == 'ok', [a['status'], b['status'], b.get('error')])
    ok('in one chat', a['session_id'] == b['session_id'], a['session_id'])
    ok('what the second one knows', want in said(b['session_id'])[-1], said(b['session_id']))
    if i == fresh: chat = a['session_id']
call('harness::send', session_id=chat, message='Which rounds do you remember?', options=MODEL['options']); time.sleep(8)
ok('an answer goes on with the latest run', '1 earlier round' in said(chat)[-1], said(chat)[-1:])
json.dump({'fresh': fresh, 'chat': chat}, open(W + '/scene.json', 'w')); print(bad, 'failed steps'); sys.exit(bool(bad))

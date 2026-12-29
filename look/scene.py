"""Made-up scene: a chat with an open question, and a schedule that writes into it."""
import json, os, subprocess, sys, time
W = os.path.dirname(os.path.abspath(__file__)); TREE = os.environ['TREE']
def call(fn, **payload):
    r = subprocess.run([W + '/scratch', 'call', fn, json.dumps(payload)], cwd=TREE, capture_output=True, text=True, timeout=60)
    if r.returncode: sys.exit(f'{fn}: ' + (r.stderr or r.stdout).strip()[-400:])
    return json.loads(r.stdout or 'null')
MODEL = {'model': 'gpt-6.3-astra', 'provider': 'openai', 'options': {'functions': {'allow': ['*']}}}
def shown(i): return next(s for s in call('cron::schedules::list')['schedules'] if s.get('id') == i)
bad = 0
def ok(name, yes, seen):
    global bad; bad += not yes; print('ok   ' if yes else 'FAIL ', name, str(seen)[:600], flush=True)
chat = call('harness::send', message='ask me', **MODEL)['session_id']
def asks(): return [e for e in call('harness::ask::list', session_id=chat).get('entries', []) if e.get('state') == 'open']
for _ in range(60):
    time.sleep(1)
    if asks(): break
ok('a question is open', len(asks()) == 1, asks())
made = call('cron::schedules::create', name='Garden news', expression='0 0 0 1 1 *', target={'agent': {'prompt': 'Tell me what is new in the garden.', 'session_id': chat}})['schedule']['id']
before = len(call('session::messages', session_id=chat)['messages'])
rid = call('cron::schedules::run', id=made)['run']['id']; time.sleep(12)
w = shown(made).get('waiting') or {}
ok('the run waits for the answer', w.get('reason') == 'answer' and w.get('run_id') == rid, w)
ok('nothing was written meanwhile', len(call('session::messages', session_id=chat)['messages']) == before and len(asks()) == 1, before)
json.dump({'chat': chat, 'made': made, 'run': rid, 'question': asks()[0].get('question_id')}, open(W + '/scene.json', 'w')); print(bad, 'failed steps'); sys.exit(bool(bad))

"""Made-up scene for what a schedule waits for: a chat at its limit, a provider that is away, and one that is signed out."""
import json, os, subprocess, sys, time
W = os.path.dirname(os.path.abspath(__file__)); TREE = os.environ['TREE']
def call(fn, **payload):
    r = subprocess.run([W + '/scratch', 'call', fn, json.dumps(payload)], cwd=TREE, capture_output=True, text=True, timeout=60)
    if r.returncode: return {'error': (r.stderr or r.stdout).strip()[-400:]}
    try: return json.loads(r.stdout)
    except ValueError: return {'raw': r.stdout.strip()[-400:]}
MODEL = {'model': 'gpt-6.3-astra', 'provider': 'openai', 'options': {'functions': {'allow': ['*']}}}
def chat(text, sid=None):
    got = call('harness::send', message=text, **({'session_id': sid} if sid else {}), **MODEL); sid = got.get('session_id') or sid; print('chat', text, str(got)[:300], flush=True)
    if not sid: sys.exit('no chat')
    for _ in range(40):
        time.sleep(1)
        if (call('harness::status', session_id=sid).get('status') or '') not in ('running', 'queued', 'working', 'streaming'): break
    return sid
ids = [m.get('id') for m in call('cron::schedules::agents').get('models', [])]; MODEL_ID = next((i for i in ids if i and i.endswith('gpt-6.3-astra')), None); print('model', MODEL_ID, len(ids), flush=True)
def save(name, prompt, expression, sid=None, **more):
    agent = {'prompt': prompt, **({'session_id': sid} if sid else {'model': MODEL_ID})}
    got = call('cron::schedules::create', name=name, expression=expression, target={'agent': agent}, **more); print('saved', name, json.dumps(got)[:300], flush=True)
    made = (got.get('schedule') or {}).get('id')
    if not made: sys.exit('not saved: ' + name)
    return made
main = chat('Keep the release moving')
quiet = save('Morning overview of open reviews', 'Which reviews wait for me?', '0 30 7 * * Mon-Fri', timezone='Europe/Paris')
away = save('Nightly dependency check', 'away', '0 0 2 * * *', timezone='Europe/Paris')
out = save('Weekly summary', 'signed-out', '0 0 17 * * Fri', timezone='Europe/Paris')
print('at the limit:', str(call('harness::status', session_id=chat('limit', main)))[:900], flush=True)
limit = save('Keep going until the list is done', 'Go on with the list', '0 * * * * *', main)
for sid in (away, out): print('run', json.dumps(call('cron::schedules::run', id=sid))[:300], flush=True)
rows = {}
for _ in range(100):
    time.sleep(1); rows = {r['id']: r for r in call('cron::schedules::list').get('schedules', [])}
    if all((rows.get(i) or {}).get('waiting') for i in (limit, away, out)): break
for i in (limit, away, out): print('row', json.dumps({k: (rows.get(i) or {}).get(k) for k in ('name', 'waiting', 'running', 'last', 'next_at')}), flush=True)
json.dump({'main': main, 'quiet': quiet, 'away': away, 'out': out, 'limit': limit}, open(W + '/scene2.json', 'w'))

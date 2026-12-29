"""Made-up scene: a schedule that stays quiet, and one that asks a function first."""
import json, os, sys, time
sys.argv = [sys.argv[0]]
W = os.path.dirname(os.path.abspath(__file__))
src = open(W + '/scene2.py').read().split("main = chat(")[0]
exec(src)
def alarm(on):
    f = W + '/alarm'
    open(f, 'w').close() if on else (os.path.exists(f) and os.remove(f))
def runs(i): return call('cron::runs::list', id=i).get('runs', [])
def run(i):
    got = call('cron::schedules::run', id=i); rid = (got.get('run') or {}).get('id')
    if not rid: sys.exit('no run: ' + str(got)[:300])
    for _ in range(60):
        time.sleep(1); r = next((r for r in runs(i) if r['id'] == rid), {})
        if r.get('status') not in (None, 'running'): return r
    sys.exit('never over')
def create(name, expression, agent, **more):
    got = call('cron::schedules::create', name=name, expression=expression, target={'agent': {'model': MODEL_ID, **agent}}, **more)
    i = (got.get('schedule') or {}).get('id'); print('saved', name, i or got, flush=True)
    return i or sys.exit(1)
alarm(True)
quiet = create('Greenhouse alarm', '0 0 0 1 1 *', {'prompt': 'Look whether the alarm is on.', 'quiet': True})
print('first run', run(quiet), flush=True)
alarm(False)
others = [chat(t) for t in ('Plan the garden for spring', 'Order new seeds')]
call('state::set', scope='try', key='open-reviews', value={'run': False})
check = create('Open reviews', '0 * * * * *', {'prompt': 'Read the open reviews and tell me which one is urgent.', 'only_if': {'function_id': 'state::get', 'input': {'scope': 'try', 'key': 'open-reviews'}}})
for _ in range(90):
    time.sleep(1); r = next((r for r in runs(check) if r.get('status') == 'ok'), None)
    if r: break
print('empty run', r, flush=True)
if not (r and r.get('nothing_to_do') and not r.get('session_id')): sys.exit('not empty')
if call('session::get', session_id=f'cron-{check}').get('meta'): sys.exit('it made a chat')
json.dump({'quiet': quiet, 'check': check, 'others': others}, open(W + '/scene3.json', 'w'))

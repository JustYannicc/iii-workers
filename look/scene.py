"""The made-up scene: a chat with saved schedules, an agent's reminders and one other observer; and a second chat with its own."""
import json, os, subprocess, sys, time
W = os.path.dirname(os.path.abspath(__file__)); TREE = os.environ['TREE']
def call(fn, **payload):
    r = subprocess.run([W + '/scratch', 'call', fn, json.dumps(payload)], cwd=TREE, capture_output=True, text=True, timeout=60)
    if r.returncode: return {'error': (r.stderr or r.stdout).strip()[-400:]}
    try: return json.loads(r.stdout)
    except ValueError: return {'raw': r.stdout.strip()[-400:]}
MODEL = {'model': 'gpt-6.3-astra', 'provider': 'openai', 'options': {'functions': {'allow': ['*']}}}
def idle(sid):
    for _ in range(40):
        time.sleep(1)
        if (call('harness::status', session_id=sid).get('status') or '') not in ('running', 'queued', 'working', 'streaming'): return
def chat(text):
    got = call('harness::send', message=text, **MODEL); sid = got.get('session_id'); print('chat', text, got, flush=True)
    if not sid: sys.exit('no chat')
    idle(sid); return sid
main, other = chat('Keep the release moving'), chat('Plan the garden')
print('mode', call('approval::set-mode', session_id=main, mode='full'), flush=True)
def observe(**args):
    got = call('harness::send', session_id=main, message='call harness::observe ' + json.dumps(args), **MODEL); print('observe', args.get('label'), str(got)[:200], flush=True); idle(main)
observe(function_id='cron::on-tick', args={'expression': '0 */10 * * * *'}, label='Look whether the build is green', once=False)
observe(function_id='harness::on-timer', args={'in_ms': 3 * 3600 * 1000}, label='Remind Ada of the release notes')
observe(function_id='session::on-created', label='Tell me when a new chat starts', once=False)
print('observers', json.dumps(call('harness::observers::list', session_id=main))[:900], flush=True)
def save(name, prompt, expression, sid=main, **more):
    got = call('cron::schedules::create', name=name, expression=expression, target={'agent': {'prompt': prompt, 'session_id': sid}}, **more)
    print('saved', name, json.dumps(got)[:200], flush=True); return (got.get('schedule') or {}).get('id')
save('Keep going until the list is done', 'Go on with the list', '0 */30 * * * *')
save('Morning overview of open reviews', 'Which reviews wait for me?', '0 30 7 * * Mon-Fri', timezone='Europe/Paris')
broken = save('Nightly dependency check', 'error', '0 0 2 * * *', timezone='America/New_York')
paused = save('Weekly summary', 'Sum up the week', '0 0 17 * * Fri'); call('cron::schedules::pause', id=paused)
save('Water the plants', 'Water them', '0 0 18 * * *', sid=other)
listed = call('cron::schedules::list', viewer_timezone='Europe/Paris')
print('list', len(listed.get('schedules', [])), flush=True)
json.dump({'main': main, 'other': other, 'broken': broken}, open(W + '/scene.json', 'w'))

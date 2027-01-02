"""Tries look.py on an engine of its own (port 18834), old programs -> new ones -> a loss made on purpose."""
import os, sys, pathlib, re, subprocess, json, time, shutil
H = pathlib.Path(__file__).resolve().parent; W = H; T = H / 'try'
shutil.rmtree(T, ignore_errors=True); T.mkdir()
for d in ('old', 'new'): (T / d).symlink_to(W / d)
src = (W / 'bench.py').read_text().replace("H = pathlib.Path(__file__).resolve().parent", f"H = pathlib.Path({str(T)!r})")
src = src[:src.index("t0 = time.time()")]
sys.argv = ['x', '18834']; b = {'__name__': 'bench'}; exec(src, b)
def look(*a): p = subprocess.run([sys.executable, str(H / 'look.py'), *a, '--iii', b['III'], '--engine', b['URL']], env=b['ENV'], capture_output=True, text=True); print(p.stdout + p.stderr[-600:], '-> ends', p.returncode, flush=True); return p.returncode
F = str(T / 'before.json'); r = []
p = b['up']('old'); b['write_state']('one'); b['write_kanban']('one'); b['write_schedules']('one'); time.sleep(6); r.append(look('before', F)); b['down'](p)
p = b['up']('new'); r.append(look('after', F))
k = b['call']('kanban::ticket::list', {'limit': 500})['tickets'][0]; b['call']('kanban::ticket::delete', {'id': k.get('key') or k['id']})
for key in b['call']('state::list_keys', {'scope': 'wb-one'})['keys']: b['call']('state::delete', {'scope': 'wb-one', 'key': key})
r.append(look('after', F)); b['down'](p)
print('TRY', 'GREEN' if r == [0, 0, 1] and not b['bad'] else 'RED', r, b['bad']); shutil.rmtree(T)

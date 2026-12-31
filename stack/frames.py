# gdb -batch -x frames.py --args TESTS ...: runs until the overflow and says what each frame on that thread's stack takes.
import collections, re
gdb.execute('set pagination off'); gdb.execute('set print thread-events off'); gdb.execute('run', to_string=True)
frame, rows = gdb.newest_frame(), []
while frame is not None:
    older = frame.older()
    if older is None: break
    size = int(older.read_register('rsp')) - int(frame.read_register('rsp'))
    rows.append((size, re.sub(r'::h[0-9a-f]{16}$', '', frame.name() or '?')))
    frame = older
print(f'FRAMES {len(rows)} BYTES {sum(s for s, _ in rows)}')
print('--- in order, from the deepest, 6 KB and more')
for size, name in rows:
    if size >= 6000: print(f'{size:8} {name[:170]}')
print('--- together by name')
total = collections.Counter()
for size, name in rows: total[name] += size
for name, size in total.most_common(25): print(f'{size:8} {name[:170]}')

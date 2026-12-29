# The one test, 12 times, with the words it had (hexadecimal digits) and with the ones it has.
from pathlib import Path
T = Path("workers/markdown-notes/tests"); s = (T / "erase.test.ts").read_text()
i = s.index('test("only what the person deleted on a device'); j = s.index('\ntest("', i); k = s.index('\ntest("')
new = s[i:j].replace('test("only what', 'test.each(Array.from({ length: 12 }, (_, n) => n))("%i only what', 1); old = new
for a, b in (("from an agent", "a1"), ("from a device", "d1"), ("in the folder", "h1")):
    assert old.count(a) == 2, a
    old = old.replace(a, b)
for name, body in (("old", old), ("new", new)): (T / f"repeat-{name}.test.ts").write_text(s[:k] + "\n" + body)

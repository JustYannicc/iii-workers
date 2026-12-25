#!/bin/bash
# Two release builds of the ADE, before and after it compresses what it sends, opened in turns on one
# machine over four made-up connections. The order swaps every round. Runs in the repository's root.
set -euo pipefail
BEFORE=45095a78dcace19cdbee12a8b0370c3cc9208e7d
AFTER=$(git rev-parse HEAD)
OUT=$RUNNER_TEMP/timing; mkdir -p "$OUT"
export CARGO_TARGET_DIR=$RUNNER_TEMP/target SKIP_UI_BUILD=1 SKIP_WEB_BUILD=1
test -f ade/web/dist/index.html
git fetch -q --depth 1 "https://github.com/$REPOSITORY.git" "$BEFORE"
echo "What differs beside tests and texts:"; git diff --stat "$BEFORE" "$AFTER" -- ade/src ade/Cargo.toml ade/web/src
build() { cargo build --release --locked --manifest-path ade/Cargo.toml --bin ade; cp "$CARGO_TARGET_DIR/release/ade" "$OUT/ade-$1"; ls -l "$OUT/ade-$1"; }
# after: level 4 instead of 6
python3 - ade/src/server.rs <<'P'
import sys
p = sys.argv[1]; s = open(p).read()
a = "CompressionLayer::new().compress_when("
assert s.count(a) == 1
open(p, "w").write(s.replace(a, "CompressionLayer::new().quality(tower_http::compression::CompressionLevel::Precise(4)).compress_when("))
P
build after
git checkout -q "$BEFORE" -- ade/src ade/Cargo.toml ade/Cargo.lock
build before
git checkout -q "$AFTER" -- ade/src ade/Cargo.toml ade/Cargo.lock
cmp -s "$OUT/ade-before" "$OUT/ade-after" && { echo "the two builds are the same"; exit 1; }
# The test's proxy only adds a wait. Give it a line speed too, shared by all files.
python3 - ade/web/e2e/stress/cold-start-stack.ts <<'P'
import sys
p = sys.argv[1]; s = open(p).read()
def sub(a, b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a, b)
sub("import net from 'node:net'\n", "import net from 'node:net'\nimport { Transform } from 'node:stream'\n")
sub("function recordingProxy(adePort: number) {\n", """const BYTES_PER_MS = Number(process.env.LINE_MBIT ?? 0) * 125
function recordingProxy(adePort: number) {
  let lineFree = 0
  const line = () =>
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        if (!BYTES_PER_MS) return done(null, chunk)
        const now = performance.now()
        lineFree = Math.max(lineFree, now) + chunk.length / BYTES_PER_MS
        setTimeout(() => done(null, chunk), lineFree - now)
      },
    })
""")
sub("answer.pipe(response)", "answer.pipe(line()).pipe(response)")
open(p, "w").write(s)
P
cd ade/web && pnpm exec playwright install --with-deps chromium >/dev/null
while read -r name wait mbit rounds; do
  echo "== $name: $wait ms per file, $mbit Mbit/s (0 = no limit), $rounds rounds, load $(cut -d' ' -f1-3 /proc/loadavg)"
  COLD_START_BASE_ADE_BIN=$OUT/ade-before COLD_START_ADE_BIN=$OUT/ade-after COLD_START_LATENCY_MS=$wait LINE_MBIT=$mbit \
    STRESS_REPEAT=$rounds STRESS_BASELINE=1 CONSOLE_STRESS_ARTIFACTS_DIR=$OUT/run pnpm test:cold-start </dev/null || { echo "== $name FAILED"; tail -n 20 "$OUT"/run/cold-start-logs/*/*.log; continue; }
  cp "$OUT/run/cold-start.json" "$OUT/$name.json"
done <<'N'
same-machine 0 0 9
fast-network 20 0 9
50-mbit 40 50 7
10-mbit 80 10 5
N
python3 - "$OUT" <<'P'
import json, os, sys
f = lambda v: f"{v['median']} ({v['min']}-{v['max']})"
print(f"{'network':14}{'visit':7}{'build':8}{'kB sent':>9}{'first text ms':>20}{'all pages ready ms':>24}")
missing = 0
for n in ("same-machine", "fast-network", "50-mbit", "10-mbit"):
    if not os.path.exists(f"{sys.argv[1]}/{n}.json"):
        missing += 1
        continue
    for r in json.load(open(f"{sys.argv[1]}/{n}.json"))["rows"]:
        kb = r["appKilobytes"]["median"] + r["workerKilobytes"]["median"]
        print(f"{n:14}{r['visit']:7}{'before' if r['build'] == 'base' else 'after':8}{kb:>9}{f(r['paintMs']):>20}{f(r['readyMs']):>24}")
sys.exit(1 if missing else 0)
P

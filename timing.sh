#!/bin/bash
# Two release builds of the ADE, before and after its console can speak another language, opened in turns on
# one machine: before, after, and after with German chosen. The order swaps every round. Runs in the
# repository's root.
set -euo pipefail
BEFORE=ca7113f350b7d0864feb0e58375cd5e80595b4c5
AFTER=$(git rev-parse HEAD)
OUT=$RUNNER_TEMP/timing; mkdir -p "$OUT"
export CARGO_TARGET_DIR=$RUNNER_TEMP/target SKIP_UI_BUILD=1 SKIP_WEB_BUILD=1
test -f ade/web/dist/index.html
git fetch -q --depth 1 "https://github.com/$REPOSITORY.git" "$BEFORE"
echo "What differs beside tests and texts:"; git diff --stat "$BEFORE" "$AFTER" -- ade/src ade/Cargo.toml ade/web/src
build() { cargo build --release --locked --manifest-path ade/Cargo.toml --bin ade; cp "$CARGO_TARGET_DIR/release/ade" "$OUT/ade-$1"; ls -l "$OUT/ade-$1"; }
build after
echo 'What loads with the General tab:'; ls -l ade/web/dist/assets | grep -E 'General|/de-| de-' ; for f in ade/web/dist/assets/*General*.js ade/web/dist/assets/de-*.json; do [ -f "$f" ] && echo "$(basename $f) $(wc -c < $f) bytes, $(gzip -c $f | wc -c) compressed"; done || true
pages() { pnpm install --frozen-lockfile --ignore-scripts >/dev/null; for p in ade/ui ade/web; do pnpm --dir $p build >/dev/null; done; }
git checkout -q "$BEFORE"; pages; find ade/src -name "*.rs" -exec touch {} +
build before
git checkout -q "$AFTER"; pnpm install --frozen-lockfile --ignore-scripts >/dev/null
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
p = "ade/web/e2e/stress/cold-start.spec.ts"; s = open(p).read()
# The same build once more with German chosen, a slower processor, and the message box beside the last worker page.
sub("    { name: 'this', adeBin: required('COLD_START_ADE_BIN') },\n", "    { name: 'this', adeBin: required('COLD_START_ADE_BIN') },\n    { name: 'german', adeBin: required('COLD_START_ADE_BIN') },\n")
sub("        try {\n          samples[i].first.push", """        await context.addInitScript((german) => {
          if (german) localStorage.setItem('iii-language', 'de')
          const look = () => {
            if (document.querySelector('[aria-label="message composer"]')) Object.assign(window, { __box: performance.now() })
            else requestAnimationFrame(look)
          }
          look()
        }, builds[i].name === 'german')
        try {
          samples[i].first.push""")
sub("  await page.goto(stack.url)\n", "  const slow = await context.newCDPSession(page)\n  await slow.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_SLOWER ?? 1) })\n  await page.goto(stack.url)\n")
sub("      firstPageMs: Math.min(...(window.__coldStart ?? []).map(({ at }) => at)),\n", "      firstPageMs: (window as unknown as { __box?: number }).__box ?? 0,\n")
open(p, "w").write(s)
P
cd ade/web && pnpm exec playwright install --with-deps chromium >/dev/null
while read -r name wait mbit cpu rounds; do
  echo "== $name: $wait ms per file, $mbit Mbit/s (0 = no limit), processor $cpu times slower, $rounds rounds, load $(cut -d' ' -f1-3 /proc/loadavg)"
  COLD_START_BASE_ADE_BIN=$OUT/ade-before COLD_START_ADE_BIN=$OUT/ade-after COLD_START_LATENCY_MS=$wait LINE_MBIT=$mbit CPU_SLOWER=$cpu \
    STRESS_REPEAT=$rounds STRESS_BASELINE=1 CONSOLE_STRESS_ARTIFACTS_DIR=$OUT/run pnpm test:cold-start </dev/null || { echo "== $name FAILED"; tail -n 20 "$OUT"/run/cold-start-logs/*/*.log; continue; }
  cp "$OUT/run/cold-start.json" "$OUT/$name.json"
done <<'N'
same-machine 0 0 1 11
slow-processor 0 0 4 9
50-mbit 40 50 1 9
N
python3 - "$OUT" <<'P'
import json, os, sys
f = lambda v: f"{v['median']} ({v['min']}-{v['max']})"
print(f"{'network':14}{'visit':7}{'build':8}{'kB sent':>9}{'first text ms':>20}{'message box ms':>20}{'all pages ready ms':>24}")
missing = 0
for n in ("same-machine", "slow-processor", "50-mbit"):
    if not os.path.exists(f"{sys.argv[1]}/{n}.json"):
        missing += 1
        continue
    for r in json.load(open(f"{sys.argv[1]}/{n}.json"))["rows"]:
        kb = r["appKilobytes"]["median"] + r["workerKilobytes"]["median"]
        print(f"{n:14}{r['visit']:7}{dict(base='before', this='after').get(r['build'], r['build']):8}{kb:>9}{f(r['paintMs']):>20}{f(r['firstPageMs']):>20}{f(r['readyMs']):>24}")
sys.exit(1 if missing else 0)
P

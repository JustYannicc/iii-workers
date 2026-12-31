set -euo pipefail
umask 077
root=$(mktemp -d "$RUNNER_TEMP/planner.XXXXXXXX")
data="$root/pg"
compared=
cleanup() {
  if [[ -f "$data/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$data" -w -m fast stop >/dev/null
  fi
  rm -rf -- "$root"
  [[ -z "$compared" ]] || rm -f -- "$compared"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export POOL_NAME=forecast-test
export POOL_WATCH_ALIAS_FILE="$root/alias"
openssl rand 32 > "$POOL_WATCH_ALIAS_FILE"
openssl rand -hex 32 > "$root/password"
WATCH_TEST_PASSWORD=$(cat "$root/password")
export WATCH_TEST_PASSWORD
WATCH_TEST_PORT=$(python3 -IBS -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export WATCH_TEST_PORT
"$PG_BIN/initdb" -D "$data" -U postgres --locale=C --encoding=UTF8 --auth=scram-sha-256 --pwfile="$root/password" > /dev/null
cat >> "$data/postgresql.auto.conf" <<EOF
port = $WATCH_TEST_PORT
listen_addresses = '127.0.0.1'
unix_socket_directories = ''
log_statement = 'none'
log_min_error_statement = 'panic'
log_parameter_max_length = 0
log_parameter_max_length_on_error = 0
EOF
"$PG_BIN/pg_ctl" -D "$data" -l "$root/database.log" -w start >/dev/null
echo "Planner started at $SECONDS seconds"
df -h "$root"
free -m
cat > "$root/heap.mjs" <<'JS'
// Account for the planner isolates separately from the main heap.
// Polling gives a lower bound on peaks. RSS covers the whole process.
import { writeSync } from "node:fs";
import { getHeapStatistics } from "node:v8";

const start = performance.now();
const emit = (values) => {
  writeSync(
    3,
    `${JSON.stringify({ ms: Math.round(performance.now() - start), ...values })}\n`
  );
};
let mainPeak = 0;
let workers = 0;
let samples = 0;
let pending = 0;
const main = setInterval(() => {
  mainPeak = Math.max(mainPeak, getHeapStatistics().used_heap_size);
}, 100).unref();
const progress = setInterval(() => {
  emit({ mainPeak, workers, samples, rss: process.memoryUsage.rss() });
}, 15_000).unref();
process.on("worker", (worker) => {
  const index = ++workers;
  let peak = 0;
  let count = 0;
  let limit = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) {
      return;
    }
    busy = true;
    pending += 1;
    worker
      .getHeapStatistics()
      .then(
        (heap) => {
          peak = Math.max(peak, heap.used_heap_size);
          limit = heap.heap_size_limit;
          count += 1;
          samples += 1;
        },
        () => {
          clearInterval(timer);
        }
      )
      .finally(() => {
        busy = false;
        pending -= 1;
      });
  }, 100).unref();
  worker.once("exit", (code) => {
    clearInterval(timer);
    emit({ index, code, count, peak, limit });
  });
});
process.on("exit", () => {
  clearInterval(main);
  clearInterval(progress);
  emit({ mainPeak, workers, samples, pending });
  if (samples === 0) {
    process.exitCode = 1;
  }
});
JS
# The function's answer goes through its contract, which puts the fields in the contract's order. So compare what the answers
# say, not their text, and print both side by side.
# In a copy beside it: the job ends with a look whether the release's files are unchanged.
compared=workers/watch/tests/postgres-forecast-compared.ts
cp workers/watch/tests/postgres-forecast.ts "$compared"
python3 -IBS - "$compared" <<'PY'
import sys
path = sys.argv[1]
with open(path) as f:
    text = f.read()
def edit(anchor, new):
    global text
    assert text.count(anchor) == 1, "unexpected test version"
    text = text.replace(anchor, new)
edit("    assert.ok(answer === before || answer === after);\n", """    const same = (other: string) =>
      isDeepStrictEqual(JSON.parse(answer), JSON.parse(other));
    writeSync(
      3,
      `COMPARED added ${teamSizes.join("+")} | same text ${answer === before || answer === after} | same content before ${same(before)} after ${same(after)}\\n  function ${answer}\\n  planner  ${before}\\n`
    );
    assert.ok(same(before) || same(after));
""")
edit('import { Worker } from "node:worker_threads";\n', 'import { Worker } from "node:worker_threads";\nimport { writeSync } from "node:fs";\nimport { isDeepStrictEqual } from "node:util";\n')
with open(path, "w") as f:
    f.write(text)
PY
status=0
/usr/bin/time -f 'wallSeconds=%e peakProcessKiB=%M' -o "$root/time" \
  node --import "$root/heap.mjs" "$compared" \
    3>&1 >"$root/result" 2>"$root/diagnostics" || status=$?
cat "$root/time"
grep -E '^(Gauge checks passed|Forecast via (thread|loop)) in [0-9]+ ms$' "$root/diagnostics" || true
du -sh "$data"
echo "Planner status $status"
if [[ "$status" != 0 ]]; then
  grep -Eo '(ForecastUnavailable|GaugeFailure|AssertionError|ERR_WORKER_OUT_OF_MEMORY|heap out of memory|postgres-forecast-compared.ts:[0-9]+)' "$root/diagnostics" | sort -u || true
  exit "$status"
fi
python3 -IBS - "$root/result" <<'PY'
import json,sys
with open(sys.argv[1]) as f:
    data=json.loads(f.readlines()[-1])
assert data["teamSizes"] == [8] and data["readings"] >= 36 * 1440
assert data["qualities"] == [["ready"] * 3] * 2
print("Added people", data["teamSizes"], "qualities", data["qualities"])
for key in ("readings","routesPerReading","seedMs","gaugeMs","gaugeDelayMs"):
    assert isinstance(data[key],(int,float))
    print(key,data[key])
for key in ("thread","loop"):
    reads=data[key]["readMs"]
    assert len(reads)==5 and all(isinstance(x,int) for x in reads)
    print(key,reads)
    for metric in ("max","p99","p50"):
        delay=data[key]["loopDelayMs"][metric]
        assert isinstance(delay,(int,float))
        print(key,metric,delay)
PY

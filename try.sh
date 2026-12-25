#!/bin/bash
# try.sh LABEL [PROGRAMS] [CASES]: one iii stack of its own on loopback, the cases on it, everything down again.
# PROGRAMS is a folder with a `harness` and an `approval-gate` to run instead of iii's released ones; one of them will do,
# and without the folder both are iii's. CASES is a list such as 1,5,D; without it every case runs.
# KNOWN = known faults that still show, `hang` and `twice` (see held.mjs); without it both have to be gone.
# III = the iii program (default: iii). PORT = the engine's port (default 49700), the made-up model takes the next one.
# It prints which case and try went as expected. What was seen stands in logs/, on this machine only.
# Exit: 0 all as expected, 1 not, 2 not started.
set -uo pipefail
label=${1:?a label} programs=${2:-} cases=${3:-}
[ -z "$programs" ] || programs=$(cd "$programs" && pwd -P) || { echo "no such folder: $2"; exit 2; }
here=$(cd "$(dirname "$0")" && pwd -P); cd "$here" || exit 2
III=${III:-iii} port=${PORT:-49700}; model=$((port + 1))
command -v "$III" >/dev/null || { echo "no iii program: set III"; exit 2; }
[ -d node_modules/iii-sdk ] || { echo "first: npm install iii-sdk@0.27.0"; exit 2; }
given=; for w in harness approval-gate; do [ -n "$programs" ] && [ -f "$programs/$w" ] && given="$given $w"; done
[ -z "$programs" ] || [ -n "$given" ] || { echo "neither a harness nor an approval-gate in $programs"; exit 2; }
mkdir "$here/lock" 2>/dev/null || { echo "a stack of this folder is already up"; exit 2; }
for p in $port $model; do (exec 3<>/dev/tcp/127.0.0.1/$p) 2>/dev/null && { echo "port $p is taken"; rmdir "$here/lock"; exit 2; }; done
dir=$here/run; rm -rf "$dir"; mkdir -p "$dir/home" "$dir/agents" "$dir/data"
logs=$here/logs/$label-$(date +%m%d-%H%M%S); mkdir -p "$logs"
sed -e "s/@PORT@/$port/; s/@MODEL@/$model/" stack.yaml > "$dir/worker-compose.yaml"
for w in $given; do
  mkdir -p "$dir/workers/$w"; cp "$programs/$w" "$dir/workers/$w/$w"; chmod +x "$dir/workers/$w/$w"
  W=$w DIR=$dir perl -0pi -e 's{(\n  \Q$ENV{W}\E:\n    worker: )package://\S+\n    version: \S+\n}{$1path://./workers/$ENV{W}\n    working_dir: .\n    scripts:\n      run: "$ENV{DIR}/workers/$ENV{W}/$ENV{W}"\n}' "$dir/worker-compose.yaml"
  grep -q "path://./workers/$w\$" "$dir/worker-compose.yaml" || { echo "the given $w is not in the stack"; rmdir "$here/lock"; exit 2; }
done
node model.mjs $model > "$logs/model.log" 2>&1 & fake=$!
(cd "$dir" && exec env -i HOME="$dir/home" PATH="$PATH" TERM=dumb LANG=en_US.UTF-8 TMPDIR="${TMPDIR:-/tmp}" III_TELEMETRY_ENABLED=false "$III" compose --up -f worker-compose.yaml) > "$logs/compose.log" 2>&1 & stack=$!
stop() {
  trap - EXIT INT TERM
  kill -INT "$stack" 2>/dev/null; for _ in $(seq 60); do kill -0 "$stack" 2>/dev/null || break; sleep 1; done
  kill "$fake" 2>/dev/null; wait "$fake" 2>/dev/null
  # Whatever this stack left behind, by number: only programs with this run's folder in their command line.
  left=$(ps -axo pid=,command= | grep -F "$dir/" | grep -v grep | awk '{print $1}')
  [ -n "$left" ] && { echo "still running, stopped by number: $left"; kill $left 2>/dev/null; sleep 3; kill -9 $left 2>/dev/null; }
  kill -0 "$stack" 2>/dev/null && kill -9 "$stack" 2>/dev/null
  cp -R "$dir/.iii/compose/default/logs" "$logs/workers" 2>/dev/null; cp "$dir/.iii/compose/default/engine.log" "$dir/worker-compose.yaml" "$dir/worker-compose.lock" "$logs/" 2>/dev/null
  rm -rf "$dir"; rmdir "$here/lock"
}
trap stop EXIT; trap 'exit 130' INT TERM
echo "$label | iii $("$III" --version) | given:${given:- nothing} | $(uname -sm) | known faults: ${KNOWN:-none}"
ask() { env -i HOME="$dir/home" PATH="$PATH" III_TELEMETRY_ENABLED=false "$III" call --engine ws://127.0.0.1:$port "$1" --json '{}' 2>/dev/null; }
ready=
for _ in $(seq 240); do kill -0 "$stack" 2>/dev/null || break; ask router::models::list | grep -q gpt-6-luna && ask harness::chat-settings::get >/dev/null && ask approval::list-pending >/dev/null && { ready=1; break; }; sleep 1; done
[ -n "$ready" ] || { echo "$label | the stack did not start"; tail -40 "$logs/compose.log"; exit 1; }
KNOWN="${KNOWN:-}" node held.mjs ws://127.0.0.1:$port "$label" "$logs" $cases 2>&1 | tee "$logs/held.log" | grep --line-buffered "^$label | "
exit "${PIPESTATUS[0]}"

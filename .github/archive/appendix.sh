#!/bin/bash
# Appendix A, steps 1 to 9, exactly as printed and in one Bash session, as the guide asks. Stops at the first error.
# Prints what a release owner needs to know: seconds, disk and memory of each step, and the results they compare.
# LAB_OWNER, LAB_REPOSITORY and LAB_VAULT hold the site's own choices.
set -eEo pipefail
blocks=$(cd "$(dirname "$0")/${LAB_BLOCKS:-appendix}" && pwd)
report=$LAB_REPORT
step=0
trap 'echo "STOPPED in step $step at line $LINENO of $(basename "${BASH_SOURCE[0]}")"' ERR
used() { df --output=used -B1M / | tail -1 | tr -d ' '; }
first=$(used)
awk '/MemAvailable/ {print $2}' /proc/meminfo > "$report/lowest-memory"
( low=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
  while sleep 1; do
    now=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
    if [ "$now" -lt "$low" ]; then low=$now; echo "$low" > "$report/lowest-memory"; fi
  done ) &
watcher=$!
for step in 1 2 3 4 5 6 7 8 9; do
  # The guide leaves one thing to the person between two steps, each time.
  if [ "$step" = 5 ]; then cp "$LAB_CA" "$OWNER/base/database-ca.crt"; fi
  if [ "$step" = 8 ]; then STAGE_SHA256=$(sed -n 's/^Stage SHA256 //p' "$report/step-7.log"); fi
  start=$SECONDS before=$(used)
  echo "== Step $step"
  # In this shell, not a child: later steps use what earlier ones set.
  # shellcheck source=/dev/null
  . "$blocks/0$step.sh" > >(tee "$report/step-$step.log") 2>&1
  sleep 0.3
  # Which compiler this machine built the worker with. The program's checksum depends on it.
  if [ "$step" = 4 ]; then
    (cd "$OWNER/tailscale-source/tailscale" && rustc --version > "$report/rust" && cargo --version >> "$report/rust") || echo "not read" > "$report/rust"
  fi
  printf '%s\t%s\t%s\n' "$step" "$((SECONDS - start))" "$(($(used) - before))" >> "$report/steps.tsv"
done
kill "$watcher"
{
  echo "seconds $SECONDS"
  echo "disk_mib $(($(used) - first))"
  echo "memory_total_kib $(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  echo "memory_lowest_free_kib $(cat "$report/lowest-memory")"
  echo "archive_bytes $(stat -c %s "$OWNER/release.tar.gz")"
  echo "stage_files $(find "$OWNER/stage" -type f | wc -l)"
  echo "worker_sha256 $(sha256sum < "$OWNER/downloads/tailscale-worker" | cut -d ' ' -f 1)"
  echo "worker_commit $(git -C "$OWNER/tailscale-source" rev-parse HEAD)"
  echo "rust $(paste -sd ';' "$report/rust")"
  echo "client_package_sha256 $(sha256sum < "$OWNER/source/packages/pools-cli/justyannicc-pools-0.1.0.tgz" | cut -d ' ' -f 1)"
  echo "runtime $RUNTIME"
} | tee "$report/summary"
(cd "$OWNER/stage" && find . -type f | sort) > "$report/stage-files"
printf '%s\n' "$RUNTIME" > "$report/runtime"

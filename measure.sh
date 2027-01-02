#!/bin/bash
# New worktree of iii-hq/workers: today's way on ext4 against shared copies on XFS in an image file on that ext4.
# Quiet and loaded, disk cache emptied before each. usage: measure.sh BRING-PROGRAM COMMIT
set -euo pipefail
BRING=$1 COMMIT=$2 TOP=$RUNNER_TEMP/m; mkdir -p "$TOP/ext4" "$TOP/xfs"; OUT=$TOP/out.csv
export III_URL=ws://127.0.0.1:9 III_ENGINE_WS_URL=ws://127.0.0.1:9
echo "folder $(df --output=fstype "$TOP" | tail -1), $(nproc) CPUs, $(df -h --output=avail "$TOP" | tail -1) free"
fallocate -l 50G "$TOP/disk.img"; mkfs.xfs -q -m reflink=1 "$TOP/disk.img"
sudo mount -o loop,noatime,nodev,nosuid "$TOP/disk.img" "$TOP/xfs"; sudo chown "$USER" "$TOP/xfs"
for fs in ext4 xfs; do
  git clone -q --no-checkout "$GITHUB_WORKSPACE/code" "$TOP/$fs/repo"; git -C "$TOP/$fs/repo" checkout -q --detach "$COMMIT"
  # Each store on its own disk, full before anything is measured.
  (cd "$TOP/$fs/repo" && pnpm install --frozen-lockfile --ignore-scripts --store-dir "$TOP/$fs/store" >/dev/null)
done
t() { local s=$(date +%s.%N); "$@" >"$TOP/last.log" 2>&1 || { tail -30 "$TOP/last.log" >&2; exit 1; }; awk -v a="$s" -v b="$(date +%s.%N)" 'BEGIN{printf "%.2f", b-a}'; }
cold() { sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null; }
load() { # four times as many workers as CPUs, and four that write to the disk
  for _ in $(seq $(($(nproc) * 4))); do (while :; do :; done) & done
  for n in 1 2 3 4; do (while :; do dd if=/dev/zero of="$TOP/noise$n" bs=1M count=300 conv=fsync status=none; done) & done
}
echo "state,way,try,checkout,packages,cpu_packages,type_check,mb_used" > "$OUT"
one() { local state=$1 fs=$2 i=$3 w="$TOP/$2/repo.$1$3" c p k y before after
  sync; before=$(df -m --output=used "$TOP/$fs" | tail -1); cold
  c=$(t git -C "$TOP/$fs/repo" worktree add -q --detach "$w" "$COMMIT")
  cold; cd "$w"
  if [ "$fs" = ext4 ]; then p=$(t /usr/bin/time -o "$TOP/cpu" -f '%U %S' pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir "$TOP/ext4/store")
  else WORKTREE=$w /usr/bin/time -o "$TOP/cpu" -f '%U %S' "$BRING" --nocapture >"$TOP/last.log" 2>&1 || { cat "$TOP/last.log"; exit 1; }; p=$(awk '/SECONDS/{print $NF}' "$TOP/last.log"); fi
  k=$(awk 'END{print $1+$2}' "$TOP/cpu"); sync; after=$(df -m --output=used "$TOP/$fs" | tail -1)
  y=-; [ "$i" != 1 ] || { cold; y=$(t pnpm --dir ade/web typecheck); }
  cd "$TOP"; echo "$state,$fs,$i,$c,$p,$k,$y,$((after - before))" | tee -a "$OUT"
}
for i in 1 2 3; do one quiet ext4 $i; one quiet xfs $i; done
load; trap 'kill $(jobs -p) 2>/dev/null || true' EXIT; sleep 3
for i in 1 2 3; do one loaded ext4 $i; one loaded xfs $i; done
{ echo '```'; column -s, -t "$OUT"; echo '```'; } | tee -a "$GITHUB_STEP_SUMMARY"
[ "$(wc -l < "$OUT")" = 13 ]

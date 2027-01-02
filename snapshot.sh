#!/bin/bash
# A new worktree with its packages, from nothing to ready: an install on ext4 against a snapshot of a ready
# folder on Btrfs (in an image file on that ext4). Quiet and loaded, disk cache emptied before each.
# "behind" = the ready folder stands 40 commits back and is brought up to date first. usage: snapshot.sh COMMIT
set -euo pipefail
COMMIT=$1 TOP=$RUNNER_TEMP/m; mkdir -p "$TOP/ext4" "$TOP/btrfs"; OUT=$TOP/out.csv; OLD=$(git -C code rev-parse "$COMMIT~40")
echo "folder $(df --output=fstype "$TOP" | tail -1), $(nproc) CPUs, $(df -h --output=avail "$TOP" | tail -1) free"
fallocate -l 30G "$TOP/disk.img"; mkfs.btrfs -q "$TOP/disk.img"
sudo mount -o loop,noatime,nodev,nosuid,user_subvol_rm_allowed "$TOP/disk.img" "$TOP/btrfs"; sudo chown "$USER" "$TOP/btrfs"
packages() { pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir "$STORE"; }
for fs in ext4 btrfs; do
  STORE=$TOP/$fs/store; git clone -q --no-checkout code "$TOP/$fs/repo"; cd "$TOP/$fs/repo"
  git checkout -q --detach "$COMMIT"; packages >/dev/null; cd - >/dev/null
done
for at in "$COMMIT" "$OLD"; do # the ready folders: each a worktree and a subvolume
  r=$TOP/btrfs/ready.$at; git -C "$TOP/btrfs/repo" worktree add -q --detach --no-checkout "$r" "$at"
  mv "$r/.git" "$r.git"; rmdir "$r"; btrfs subvolume create "$r" >/dev/null; mv "$r.git" "$r/.git"
  (cd "$r" && git reset -q --hard "$at" && packages >/dev/null && git status --porcelain | head -3)
done
install_it() { git -C "$TOP/ext4/repo" worktree add -q -b "$2" "$1" "$COMMIT"; cd "$1"; STORE=$TOP/ext4/store packages; }
snapshot_it() { # path, branch, commit of the ready folder
  local r=$TOP/btrfs/ready.$3 g
  git -C "$TOP/btrfs/repo" worktree add -q --detach --no-checkout "$1" "$3"; mv "$1/.git" "$1.git"; rmdir "$1"
  btrfs subvolume snapshot "$r" "$1" >/dev/null
  g=$(git -C "$r" rev-parse --absolute-git-dir); mv -f "$1.git" "$1/.git"; cd "$1"; cp "$g/index" "$(git rev-parse --absolute-git-dir)/index"
  git checkout -q -b "$2" "$COMMIT"
  git diff --quiet "$3" "$COMMIT" -- pnpm-lock.yaml '*package.json' || STORE=$TOP/btrfs/store packages
}
t() { local s=$(date +%s.%N); ( "$@" ) >"$TOP/last.log" 2>&1 || { tail -30 "$TOP/last.log" >&2; exit 1; }; awk -v a="$s" -v b="$(date +%s.%N)" 'BEGIN{printf "%.2f", b-a}'; }
cold() { sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null; }
status() { [ -z "$(git -C "$1" status --porcelain)" ]; }
used() { sync; [ "$1" = ext4 ] || btrfs filesystem sync "$TOP/btrfs"; df -m --output=used "$TOP/$1" | tail -1; }
gone() { if [ "$1" = ext4 ]; then git -C "$TOP/ext4/repo" worktree remove --force "$2"; else btrfs subvolume delete "$2" >/dev/null; git -C "$TOP/btrfs/repo" worktree prune; fi; }
load() { for _ in $(seq $(($(nproc) * 4))); do (while :; do :; done) & done
  for n in 1 2 3 4; do (while :; do dd if=/dev/zero of="$TOP/noise$n" bs=1M count=300 conv=fsync status=none; done) & done; }
echo "state,way,try,ready_s,first_status_s,type_check_s,mb,removed_s" > "$OUT"
one() { local state=$1 way=$2 i=$3 fs=btrfs at=$COMMIT w s g y=- before after
  [ "$way" = install ] && fs=ext4; [ "$way" = behind ] && at=$OLD; w=$TOP/$fs/chat.$state.$way.$i; before=$(used $fs); cold
  if [ "$way" = install ]; then s=$(t install_it "$w" "$state-$way-$i"); else s=$(t snapshot_it "$w" "$state-$way-$i" "$at"); fi
  after=$(used $fs); cold; g=$(t status "$w"); [ "$(git -C "$w" rev-parse HEAD)" = "$COMMIT" ]
  if [ "$i" = 1 ]; then y=$(t pnpm --dir "$w/ade/web" typecheck); fi
  echo "$state,$way,$i,$s,$g,$y,$((after - before)),$(t gone $fs "$w")" | tee -a "$OUT"
}
for i in 1 2 3; do for way in install snapshot behind; do one quiet $way $i; done; done
load; trap 'kill $(jobs -p) 2>/dev/null || true' EXIT; sleep 3
for i in 1 2 3; do for way in install snapshot behind; do one loaded $way $i; done; done
{ echo '```'; column -s, -t "$OUT"; echo '```'; } | tee -a "$GITHUB_STEP_SUMMARY"
[ "$(wc -l < "$OUT")" = 19 ]

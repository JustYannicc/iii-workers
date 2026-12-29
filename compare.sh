#!/bin/bash
# Every spreadsheet of calamine's own tests, converted with the old and the new version. Differences are shown; none of them is an error by itself.
set -uo pipefail
code=$1; root=$PWD; mkdir -p old new
build() { # what, commit
  git -C "$code" worktree add -q "$root/src-$1" "$2" && cd "$root/src-$1/document" && cp Cargo.lock vendor/anydoc/Cargo.lock && cd vendor/anydoc &&
  CARGO_TARGET_DIR=$root/target-$1 cargo build -q --example convert && awk '/^name = "calamine"/{getline; print "'"$1"': calamine " $3}' Cargo.lock; cd "$root"
}
export RUSTUP_TOOLCHAIN=1.97.1
build old HEAD^ & build new HEAD & wait
[ -x target-old/debug/examples/convert ] && [ -x target-new/debug/examples/convert ] || { echo "::error::no converter"; exit 1; }
git clone -q --depth 1 --branch v0.41.0 https://github.com/tafia/calamine.git sheets 2>/dev/null
cd sheets; find . -type f | grep -iE '\.(xls|xlsx|xlsm|xlsb|ods)$' | sort > ../list; cd ..
one() { f=$1; n=$(echo "$f" | tr '/ ' '__')
  for v in old new; do (ulimit -v 4000000; timeout 30 target-$v/debug/examples/convert "sheets/$f" > "$v/$n.out" 2> "$v/$n.err"; echo "exit $?" >> "$v/$n.err"); done
  a=$(grep -o 'exit .*' "old/$n.err" | tail -1); b=$(grep -o 'exit .*' "new/$n.err" | tail -1)
  if [ "$a" = "$b" ] && cmp -s "old/$n.out" "new/$n.out"; then echo "same ($a) $f"
  elif [ "$a" = "exit 0" ] && [ "$b" != "exit 0" ]; then echo "REFUSED NOW $f: $(head -c 300 "new/$n.err" | tr '\n' ' ')"
  elif [ "$a" != "exit 0" ] && [ "$b" = "exit 0" ]; then echo "READ NOW $f (before: $(head -c 200 "old/$n.err" | tr '\n' ' '))"
  else echo "OTHER TEXT $f ($a, $b)"; diff "old/$n.out" "new/$n.out" | head -12; [ "$a" = "$b" ] || { echo "before:"; head -c 300 "old/$n.err"; echo "now:"; head -c 300 "new/$n.err"; }; fi; }
while read -r f; do one "$f"; done < list > result.txt
echo "$(wc -l < list) files"; grep -oE '^(same \([^)]*\)|REFUSED NOW|READ NOW|OTHER TEXT)' result.txt | sort | uniq -c; grep -v '^same' result.txt

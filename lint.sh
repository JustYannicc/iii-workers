# Style: only what is worse than on iii's main counts. Usage: lint.sh MAIN_COMMIT, in ade/web.
find_all(){ xargs pnpm exec biome check --colors=off --max-diagnostics=none --diagnostic-level=error 2>&1 | tee "$1.log" | grep -oE '^(src|e2e)/[^ ]+ (lint/[^ ]+|format|assist[^ ]*|parse|suppressions[^ ]*)' | sed -E 's/:[0-9]+:[0-9]+//' | sort | uniq -c > "$1"; tail -4 "$1.log"; grep -q '^Checked' "$1.log"; }
sort -u "$RUNNER_TEMP/files" > "$RUNNER_TEMP/mine.txt"
find_all "$RUNNER_TEMP/mine" < "$RUNNER_TEMP/mine.txt" || { echo "biome did not run"; exit 1; }
git fetch -q --depth 1 https://github.com/iii-hq/workers.git "$1" || exit 1
while read -r f; do git cat-file -e "$1:ade/web/$f" 2>/dev/null && echo "$f"; done < "$RUNNER_TEMP/mine.txt" > "$RUNNER_TEMP/both.txt"
xargs git checkout -q "$1" -- < "$RUNNER_TEMP/both.txt"
find_all "$RUNNER_TEMP/main" < "$RUNNER_TEMP/both.txt" || { echo "biome did not run on main"; exit 1; }
git checkout -q HEAD -- .
echo "worse than main:"
awk 'NR==FNR{was[$2" "$3]=$1;next} $1>was[$2" "$3]+0{print;bad=1} END{exit bad}' "$RUNNER_TEMP/main" "$RUNNER_TEMP/mine"

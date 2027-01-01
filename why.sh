# the rounds in which the phone's newest words went, and two with sent words left over: each alone, with its story, on both versions
set -u; cd ade/web
one() { env OTHERS=1 RUNS=1 PATIENCE=300000 ALWAYS=1 FROM=$1 $2 pnpm exec vitest run src/hooks/draft-fuzz.test.tsx -t "$3" --silent=false > "$RUNNER_TEMP/one.txt" 2>&1 < /dev/null || true; sed -n "/^seed $1/,/^(.*rounds: /p" "$RUNNER_TEMP/one.txt" | tail -n "$4"; }
S="SLEEP=1 ALONE=1 OWN=1 HUMAN=1 SLOW=3000"; E="ALONE=1 EARLY=1 SLOW=3000"
env OTHERS=1 RUNS=600 PATIENCE=300000 TOLD="$RUNNER_TEMP/why.txt" FROM=96000 $S pnpm exec vitest run src/hooks/draft-fuzz.test.tsx -t empty --silent=false > "$RUNNER_TEMP/log.txt" 2>&1 < /dev/null || true
cat "$RUNNER_TEMP/why.txt" || { tail -40 "$RUNNER_TEMP/log.txt"; exit 1; }
seeds=$(grep "^PHONE SEEDS" "$RUNNER_TEMP/why.txt" | cut -d' ' -f3-)
for at in "#2870" "iii's main"; do
  if [ "$at" = "iii's main" ]; then git fetch -q --depth 1 https://github.com/JustYannicc/workers.git 8ae6bc5558e22f8e3cf6c4b29b4139827973ee4d; git checkout -q FETCH_HEAD -- src; fi
  for s in $seeds; do echo "######## phone's words, round $s alone, $at"; one $s "$S" empty 400; done
  for s in 82056 82066; do echo "######## left over, round $s alone, $at"; one $s "$E" empty 120; done
done

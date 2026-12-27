# On a runner, in ade/web, with chat/find-opens-folds staged on #3040's head.
D=$(cd "$(dirname "$0")" && pwd); bad=0
unit() { pnpm exec vitest run --maxWorkers=2 src/lib/streaming-markdown src/components/chat/row-heights src/components/chat/FoldedText src/components/chat/keep-reading-line src/components/chat/use-reading-place src/components/chat/find src/components/chat/MessageList; }
lists() { pnpm exec playwright test --config e2e/stress/lists.config.ts --project=chromium --output /tmp/o "$@"; }
want() { echo "== $1: exit $2, has to be $3"; [ "$2" = "$3" ] || bad=1; }
JUMP="a jump from outside lands"
pnpm exec tsc -b --noEmit; want types $? 0
unit; want units $? 0
lists; want "all browser tests of the lists" $? 0
lists transcript-reading transcript-place -g "$JUMP|very long answer|guessed for its narrow|when the column changes" --repeat-each=5; want "the three that were red, five times" $? 0
# The cause of the jump: with the old guesses it lands only with the fix.
(cd ../.. && git apply "$D/old-guess.patch") || exit 1
lists transcript-reading -g "$JUMP"; want "the jump, old guesses, with the fix" $? 0
(cd ../.. && git apply "$D/old-jump.patch") || exit 1
lists transcript-reading -g "$JUMP"; want "the jump, old guesses, without the fix" $? 1
exit $bad

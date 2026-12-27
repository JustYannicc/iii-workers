#!/bin/bash
# Notes begin, end, exit code and the pool's own ready answers. A call that has no end was cut off by its caller.
real=@DOCKER@
case " $* " in
  *" call "*) name=$(printf '%s\n' "$@" | grep -A1 -x call | tail -1) ;;
  # The supervisor's own look at the containers. Gateway's side inspects too.
  *" inspect "*"{{.State.Status}} {{.RestartCount}}"*) name=containers ;;
  *" inspect "*) name=inspect ;;
  *generation.mjs*) name=generation ;;
  *) exec "$real" "$@" ;;
esac
echo "$EPOCHREALTIME $$ begins $name" >> @LOG@.all
note=$(mktemp)
out=$("$real" "$@" 2>"$note")
code=$?
kept=
case $name in
  # A worker that is missing comes back as an error inside a good answer.
  engine::functions::info|engine::workers::info) kept="errors $(printf %s "$out" | grep -o '"error"' | wc -l) $(printf %s "$out" | grep -oE '"(function_id|id)": *"[a-z:-]+"' | head -40 | tr '\n' ' ')" ;;
  *::status|containers|inspect) kept=$(printf %s "$out" | head -c 200 | tr '\n' ' ') ;; esac
echo "$EPOCHREALTIME $$ ends $name exit $code $kept" >> @LOG@.all
if [ $code -ne 0 ] || { [ $name != inspect ] && [ $name != containers ] && [ $name != generation ] && [ "${out:0:1}" != "{" ] && [ "${out:0:1}" != "[" ]; }; then
  printf '%s %s exit %s answer %s error %s\n' "$EPOCHREALTIME" "$name" "$code" \
    "$(printf %s "$out" | head -c 80 | tr '\n' ' ')" "$(head -c 400 "$note" | tr '\n' ' ')" >> @LOG@
fi
cat "$note" >&2
rm -f "$note"
[ -n "$out" ] && printf '%s\n' "$out"
exit $code

#!/bin/bash
# Notes begin, end, exit code and the pool's own ready answers. A call that has no end was cut off by its caller.
real=@DOCKER@
case " $* " in
  *" call "*) name=$(printf '%s\n' "$@" | grep -A1 -x call | tail -1) ;;
  *" inspect "*) name=inspect ;;
  *generation.mjs*) name=generation ;;
  *) exec "$real" "$@" ;;
esac
echo "$EPOCHREALTIME $$ begins $name" >> @LOG@.all
note=$(mktemp)
out=$("$real" "$@" 2>"$note")
code=$?
kept=
case $name in *::status|inspect) kept=$(printf %s "$out" | head -c 200 | tr '\n' ' ') ;; esac
echo "$EPOCHREALTIME $$ ends $name exit $code $kept" >> @LOG@.all
if [ $code -ne 0 ] || { [ $name != inspect ] && [ $name != generation ] && [ "${out:0:1}" != "{" ] && [ "${out:0:1}" != "[" ]; }; then
  printf '%s %s exit %s answer %s error %s\n' "$EPOCHREALTIME" "$name" "$code" \
    "$(printf %s "$out" | head -c 80 | tr '\n' ' ')" "$(head -c 400 "$note" | tr '\n' ' ')" >> @LOG@
fi
cat "$note" >&2
rm -f "$note"
[ -n "$out" ] && printf '%s\n' "$out"
exit $code

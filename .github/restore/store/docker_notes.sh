#!/bin/bash
real=REAL
case " $* " in *" call "*) ;; *) exec "$real" "$@" ;; esac
note=$(mktemp)
out=$("$real" "$@" 2>"$note")
code=$?
if [ $code -ne 0 ] || { [ "${out:0:1}" != "{" ] && [ "${out:0:1}" != "[" ]; }; then
  name=$(printf '%s\n' "$@" | grep -A1 -x call | tail -1)
  printf '%s %s exit %s answer %s error %s\n' "$(date +%s.%N)" "$name" "$code" \
    "$(printf %s "$out" | head -c 80 | tr '\n' ' ')" "$(head -c 400 "$note" | tr '\n' ' ')" >> LOG
fi
rm -f "$note"
[ -n "$out" ] && printf '%s\n' "$out"
exit $code

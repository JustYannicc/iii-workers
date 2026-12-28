# every sentence of the reader, by kind
cd "$(dirname "$0")"; R=${R:-../reader}; count(){ awk -v n="$1" '{k=$1" "$2; c[k]++} END{printf "%s: old+new took %d, only new %d, only old %d, none %d\n", n, c["true true"], c["false true"], c["true false"], c["false false"]}'; }
for f in $R/bad?.tsv; do ./drive $f; done > bad.out; count wrong < bad.out
for f in $R/good?.tsv replies.tsv; do ./drive $f; done > good.out; count good < good.out
for f in others.tsv $R/en.tsv $R/oth.tsv $R/oth2.tsv; do ./drive $f 2>/dev/null; done > oth.out; count "other languages" < oth.out

R=${R:-../reader}; Q=${Q:-../reader3}; count(){ awk -v n="$1" '{k=$1" "$2; c[k]++} END{printf "%s: old+new %d, only new %d, only old %d, none %d\n", n, c["true true"], c["false true"], c["true false"], c["false false"]}'; }
run(){ for f in "$@"; do ./drive $f 2>/dev/null; done; }
run $R/bad?.tsv > bad.out; count "wrong, second reader" < bad.out
run $R/good?.tsv replies.tsv > good.out; count "good, second reader" < good.out
run $Q/bad?.tsv > bad3.out; count "wrong, third reader" < bad3.out
run $Q/good.tsv $Q/good2.tsv > good3.out; count "good, third reader" < good3.out
run others.tsv $R/en.tsv $R/oth.tsv $R/oth2.tsv $Q/oth.tsv > oth.out; count "other languages" < oth.out

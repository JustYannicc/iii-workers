cd "$OWNER/source/examples/cliproxy"
go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u > "$OWNER/modules.txt"
(
printf '=== Go\n'
cat "$(go env GOROOT)/LICENSE"
while read -r MODULE VERSION DIR
do
  printf '\n=== %s %s\n' "$MODULE" "$VERSION"
  find "$DIR" -maxdepth 1 -type f \( -iname 'LICEN[CS]E*' -o -iname 'NOTICE*' -o -iname 'COPYING*' \) -exec cat {} +
done < "$OWNER/modules.txt"
) > "$OWNER/NOTICES.txt"
wc -l < "$OWNER/modules.txt"
ls -l "$OWNER/NOTICES.txt"

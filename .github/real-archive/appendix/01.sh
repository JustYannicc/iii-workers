umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 3719c1fdb06e6eaeebe4bff426b326354d102434
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

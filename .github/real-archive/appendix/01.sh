umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 47fba57abb83c56b8698502fef8ede9e8df0c2bb
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

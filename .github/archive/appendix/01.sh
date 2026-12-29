umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 101ebc808c1a11671304300b6e12f2ec81d4dbbd
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 1e70bfc1683dc9ff0f210a1b1976879006547af3
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

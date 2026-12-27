umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach a39aeb67510d24fb049273b02c689a4dc6d9de0d
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

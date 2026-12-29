umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 2e2b1c349bae7c16cf3b347adadf8c379700c42d
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 272cb73fdfc70f5b8e992fb74dc9eca21fd2fd7b
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

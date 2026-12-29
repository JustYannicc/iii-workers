umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach b86a7b6e93904496d1267316523f6dd0f5d56e8f
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

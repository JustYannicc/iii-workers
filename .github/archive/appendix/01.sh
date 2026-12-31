umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 0412ede3c37a788b93af4e9345dd0429e733097e
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

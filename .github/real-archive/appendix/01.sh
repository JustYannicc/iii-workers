umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 02655eb95cc9b4d5fbe5bd47dff7a97e73ba15c4
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

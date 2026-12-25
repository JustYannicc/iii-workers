umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 8fe0079860b121ed79e836dd1751aedac8e7a434
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

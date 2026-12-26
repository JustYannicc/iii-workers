umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 54fcdc7c47d4c62f3aa90735594e444c8d6e7cdd
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

umask 077
OWNER="$LAB_OWNER"
mkdir -m 700 "$OWNER"
cd "$OWNER"
git clone https://github.com/JustYannicc/iii-workers source
cd source
git checkout --detach 951c4e8400ac9b5b049b38cfbf597f460d04652a
pnpm install --frozen-lockfile
test -z "$(git status --porcelain)" && echo "clean checkout"

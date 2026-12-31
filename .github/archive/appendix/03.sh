cd "$OWNER"
mkdir stock home
cp source/examples/pool-runtime/worker-compose.lock stock/
cat > stock/worker-compose.yaml <<'YAML'
containers:
  state:
    worker: package://state
    version: "0.23.5"
  secrets:
    worker: package://secrets
    version: "0.2.6"
  cron:
    worker: package://cron
    version: "0.22.4"
YAML
(cd stock && env -i PATH="$PATH" HOME="$OWNER/home" III_TELEMETRY_ENABLED=false "$OWNER/downloads/iii" --no-update-check compose build --frozen)
for NAME in cron secrets state
do
  mkdir "receipts/$NAME"
  cp home/.iii/compose/packages/"$NAME"-*/.iii-compose-integrity.json "receipts/$NAME/"
done
ls -A receipts/*

# up.sh <iii binary> <iii-directory binary> : starts the proxy and the stack in this folder, and waits for it
mkdir -p workers/iii-directory agents data/skills
cp "$2" workers/iii-directory/iii-directory; cp run.sh workers/iii-directory/; : > directory.log
nohup node proxy.mjs > proxy.log 2>&1 & echo $! > proxy.pid
nohup "$1" compose --up -f worker-compose.yaml > compose.log 2>&1 & echo $! > compose.pid
for n in $(seq 240); do
  curl -fs -o /dev/null http://127.0.0.1:49712/ && "$1" call --engine ws://127.0.0.1:49711 harness::chat-settings::get --json '{}' > /dev/null 2>&1 && { echo "up after $n s"; exit 0; }
  sleep 1
done
echo "not up"; tail -n 30 compose.log; exit 1

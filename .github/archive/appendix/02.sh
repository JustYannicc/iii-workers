cd "$OWNER"
(
set -eu
mkdir downloads archives receipts base
fetch() { curl --fail --silent --show-error --location --proto '=https' -o "$1" "$2"; echo "$3  $1" | sha256sum --check --strict; }
IIIW=https://api.workers.iii.dev/download
LINUX=aarch64-unknown-linux-gnu
fetch downloads/iii.tar.gz https://github.com/iii-hq/iii/releases/download/iii/v0.28.0/iii-$LINUX.tar.gz d80be37acdd1374f3997f46fffc0a250e7877f7eca89be67d3c06d7834454aa2
fetch archives/cron.tar.gz $IIIW/cron/0.22.4/$LINUX e6a501cb2fd74b3903a63f03a6b1d6d9843a4cb8916ce47f4051fbb86daff2a1
fetch archives/secrets.tar.gz $IIIW/secrets/0.2.6/$LINUX 9070aa744de045fe4303bb67ca442afb483c475a20c5dfdbaba0fda4b95bd6da
fetch archives/state.tar.gz $IIIW/state/0.23.5/$LINUX fb41fbc1c9d737af0e0e3b0601be8cc60fbca7e7d036dea9a1796d0b69a01187
fetch downloads/slack.tar.gz $IIIW/slack/0.2.10/$LINUX 4c6ad0222bee55837e6bd89250369945732f5cfd80271732a6af80034aa21eb2
fetch downloads/console.tar.gz $IIIW/ade/1.18.2/$LINUX 786bae381d4079e2557eea430c0a3b3dbecf1a40d4fe50b239bdfba76a71382e
fetch downloads/node.tar.gz https://nodejs.org/dist/v26.15.0/node-v26.15.0-linux-arm64.tar.gz 7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67
fetch downloads/tailscale.tar.gz https://pkgs.tailscale.com/stable/tailscale_1.106.6_arm64.tgz 76acc25127c51ea02241030e996e986144d8b9e1097140bba84bd37853ed0c28
tar -xzf downloads/iii.tar.gz -C downloads iii
tar -xzf downloads/slack.tar.gz -C downloads slack
tar -xzf downloads/node.tar.gz -C base --strip-components=2 node-v26.15.0-linux-arm64/bin/node
tar -xzf downloads/tailscale.tar.gz -C base --strip-components=1 tailscale_1.106.6_arm64/tailscale tailscale_1.106.6_arm64/tailscaled
echo "all fetched"
)

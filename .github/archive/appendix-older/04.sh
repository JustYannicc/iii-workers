cd "$OWNER"
git clone https://github.com/JustYannicc/workers tailscale-source
cd tailscale-source
git checkout --detach 58f3f927cee404ce6abc36ef250590e8e5818b99
cd tailscale
cargo build --release --locked --bin tailscale
cp target/release/tailscale "$OWNER/downloads/tailscale-worker"
cd "$OWNER"
downloads/tailscale-worker --help > /dev/null && sha256sum downloads/tailscale-worker

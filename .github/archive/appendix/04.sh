cd "$OWNER"
git clone https://github.com/JustYannicc/workers tailscale-source
cd tailscale-source
git checkout --detach 24de0cd9c6e7009fe26e231137e98700c88358b7
cd tailscale
cargo build --release --locked --bin tailscale
cp target/release/tailscale "$OWNER/downloads/tailscale-worker"
cd "$OWNER"
downloads/tailscale-worker --help > /dev/null && sha256sum downloads/tailscale-worker

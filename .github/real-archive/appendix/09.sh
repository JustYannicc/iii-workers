cd "$OWNER/source/packages/pools-cli"
pnpm pack
pnpm verify:pack ./justyannicc-pools-0.1.0.tgz
sha256sum justyannicc-pools-0.1.0.tgz

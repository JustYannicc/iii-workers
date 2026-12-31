cd "$OWNER"
REPOSITORY="$LAB_REPOSITORY"
cat > base/Dockerfile <<'DOCKER'
FROM ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates libstdc++6 libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 node tailscale tailscaled /usr/local/bin/
COPY --chmod=0444 database-ca.crt /usr/local/share/ca-certificates/
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/database-ca.crt
RUN update-ca-certificates && test "$(node --version)" = v26.15.0 && tailscale version && tailscaled --version
CMD []
DOCKER
docker buildx use pool-release 2>/dev/null || docker buildx create --name pool-release --driver docker-container --use
docker buildx build --platform linux/arm64 --metadata-file base.json --output "type=image,name=$REPOSITORY/runtime,push=true,push-by-digest=true" base
RUNTIME="$REPOSITORY/runtime@$(python3 -c 'import json; print(json.load(open("base.json"))["containerimage.digest"])')"
echo "$RUNTIME"

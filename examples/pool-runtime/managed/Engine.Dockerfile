ARG RUNTIME
FROM ${RUNTIME}
USER root
COPY --chmod=0555 iii /usr/local/bin/iii
COPY --chmod=0555 engine_start.py /opt/pool/engine_start.py
COPY --chown=10001:10001 project/ /opt/pool/project/
COPY --chown=10001:10001 image-home/ /opt/pool/image-home/
RUN set -eu; \
    test "$(uname -m)" = aarch64; \
    test "$(node --version)" = v26.15.0; \
    /usr/bin/python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; \
    test -s /etc/ssl/certs/ca-certificates.crt; \
    cli="$(tailscale version)"; daemon="$(tailscaled --version)"; \
    test -n "$cli" && test "${cli%%[[:space:]]*}" = "${daemon%%[[:space:]]*}" || exit 1; \
    chmod 0755 /opt /opt/pool; \
    install -d -o 10001 -g 10001 -m 0700 /run/pool/state /run/pool/vault /run/pool/home \
        /opt/pool/project/.iii /private/onepassword /identity
ENV HOME=/run/pool/home III_TELEMETRY_ENABLED=false PATH=/usr/local/bin:$PATH
USER 10001:10001
WORKDIR /opt/pool/project
# Exercise the exact cache layout without network before accepting the image.
RUN --network=none set -eu; \
    for worker in ./workers/*/dist/index.js; do node --check "$worker"; done; \
    ./workers/tailscale/tailscale --help >/dev/null; \
    /usr/bin/python3 -IBS /opt/pool/engine_start.py build
ENTRYPOINT ["/usr/bin/python3", "-IBS", "/opt/pool/engine_start.py"]

# Build from a clean directory containing only the files listed here.
FROM alpine:3@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc AS proxy
COPY --chmod=0555 restrict pool-proxy start-proxy.sh /bin/
COPY CLIProxyAPI-LICENSE /licenses/
RUN test -s /etc/ssl/certs/ca-certificates.crt && mkdir -p /run/pool/in && chown 10001:10001 /run/pool/in
VOLUME ["/run/pool/in"]
USER 10001:10001
ENTRYPOINT ["/bin/restrict","/bin/start-proxy.sh"]
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD ["/bin/restrict","/bin/pool-proxy","check"]

FROM proxy AS with-notices
COPY --chmod=0444 DEPENDENCY-NOTICES.txt /licenses/DEPENDENCY-NOTICES.txt
RUN test -f /licenses/DEPENDENCY-NOTICES.txt && test -s /licenses/DEPENDENCY-NOTICES.txt

# Keep the five-file build as the default for existing callers.
FROM proxy AS legacy

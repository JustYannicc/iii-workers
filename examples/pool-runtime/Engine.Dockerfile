# The base contains Python 3, iii, a frozen Compose project with cached
# workers, and the gateway executable. Never put credentials into this image.
ARG BASE=scratch
FROM ${BASE}
USER root
COPY --chmod=0555 supervise.py /opt/pool/supervise.py
RUN test -x /opt/pool/gateway && test -r /opt/pool/project/worker-compose.lock && \
    command -v python3 && command -v iii && \
    mkdir -p /run/pool/out /run/pool/state && chown 10001:10001 /run/pool/out /run/pool/state
VOLUME ["/run/pool/out","/run/pool/state"]
USER 10001:10001
ENTRYPOINT ["python3","-I","/opt/pool/supervise.py"]
HEALTHCHECK --interval=15s --timeout=8s --retries=3 CMD ["python3","-I","/opt/pool/supervise.py","check"]

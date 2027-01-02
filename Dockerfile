FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends python3 strace ca-certificates curl libgcc-s1 libstdc++6 && rm -rf /var/lib/apt/lists/*
WORKDIR /trial
COPY check.sh one-turn.py replies.py check-network.py requests_seen.py cards.py settings.py profile.sh check-children.py ./
COPY grok-wrapper /trial/bin/grok
RUN bash check.sh install && chmod +x /trial/bin/grok
USER 1000:1000
ENTRYPOINT ["bash","check.sh"]

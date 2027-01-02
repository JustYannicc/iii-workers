"""Match each traced process to its relay, including attempts that failed."""
from pathlib import Path
import re
import sys

saw = set()
started = set()
for meta in Path("traces").glob("*.meta"):
    port, kind = meta.read_text().split()
    started.add(kind)
    if not port.isdecimal() or not 0 < int(port) <= 65535:
        sys.exit("Missing relay port")
    allowed = re.compile(r'AF_INET, sin_port=htons\(' + port + r'\), sin_addr=inet_addr\("127\.0\.0\.1"\)')
    for line in meta.with_suffix("").read_text().splitlines():
        if "AF_INET" not in line:
            continue
        if len(allowed.findall(line)) != line.count("AF_INET"):
            sys.exit(f"{kind} attempted an unexpected network destination")
        if "connect(" in line:
            saw.add(kind)
if "version" not in started:
    sys.exit("Grok version was not checked")
if "profile" not in saw:
    sys.exit("Missing connection from Grok to the relay")
print("Grok connected only to the expected loopback ports")

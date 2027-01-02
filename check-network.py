"""Only the synthetic endpoint may receive IP traffic, including attempts."""
from pathlib import Path
import re
import sys

trace = Path(sys.argv[1]).read_text()
connected = False
for line in trace.splitlines():
    # No name lookups, other ports, or external addresses. Check every
    # destination in a batch and fail on incomplete/truncated addresses.
    if "AF_INET" not in line:
        continue
    allowed = re.findall(r'AF_INET, sin_port=htons\(18080\), sin_addr=inet_addr\("127\.0\.0\.1"\)', line)
    if len(allowed) != line.count("AF_INET"):
        sys.exit("The agent attempted another network destination.")
    if "connect(" in line:
        connected = True
if not connected:
    sys.exit("Did not observe a connection to the gateway.")
print("Only the test gateway was contacted.")

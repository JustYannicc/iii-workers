"""Access looks up the task's lease once. Let the gateway acquire it first."""

import http.client
import os
import time


def main():
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        connection = http.client.HTTPConnection("127.0.0.1", 39870, timeout=1)
        try:
            connection.request("GET", "/livez")
            if connection.getresponse().status == 200:
                break
        except (OSError, http.client.HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(0.5)
    else:
        raise SystemExit(1)
    # Access still verifies ownership in PostgreSQL before serving.
    os.execlp("node", "node", "dist/index.js")


if __name__ == "__main__":
    main()

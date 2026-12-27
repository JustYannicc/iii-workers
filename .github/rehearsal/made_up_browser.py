#!/usr/bin/python3 -I
"""The desktop's default browser on the made-up machine: a person who approves what the page asks."""
import http.client
from pathlib import Path
import ssl
import sys
from urllib.parse import parse_qs, urlencode, urlsplit

HOME = Path(__file__).resolve().parent


def fetch(url):
    parts = urlsplit(url)
    if parts.scheme == "https":
        trust = ssl.create_default_context(cafile=HOME / "tls/ca.crt")
        connection = http.client.HTTPSConnection(parts.hostname, parts.port or 443, timeout=20, context=trust)
    else:
        connection = http.client.HTTPConnection(parts.hostname, parts.port, timeout=20)
    try:
        connection.request("GET", parts.path + ("?" + parts.query if parts.query else ""))
        reply = connection.getresponse()
        return reply.status, reply.getheader("location"), reply.read(65536)
    finally:
        connection.close()


def returned(address, code, state):
    status, _, _ = fetch(address + "?" + urlencode({"code": code, "state": state}))
    assert status == 200
    return urlsplit(address).port


def main(url):
    import json
    parts = urlsplit(url)
    if parts.hostname == "127.0.0.1" and parts.path.startswith("/open/"):
        status, issuer, _ = fetch(url)
        assert status == 302
        address = parse_qs(urlsplit(issuer).query)["redirect_uri"][0]
        status, _, body = fetch(issuer)
        assert status == 200
        answer = json.loads(body)
        return "administrator", returned(address, answer["code"], answer["state"])
    assert url.startswith("https://auth.openai.com/oauth/authorize?")
    asked = parse_qs(parts.query)
    return "provider", returned(asked["redirect_uri"][0], "made-up-code", asked["state"][0])


if __name__ == "__main__":
    try:
        line = "{} {}".format(*main(sys.argv[1]))
    except Exception as error:
        line = "failed " + type(error).__name__
    with (HOME / "browser.log").open("a") as log:
        log.write(line + "\n")

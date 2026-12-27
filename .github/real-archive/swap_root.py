"""Copy the built Tailscale worker with the key of one compiled-in authority replaced by a throwaway one.

The worker checks its exit address over https and trusts only the authorities inside its own file, so a made-up
address page needs one of them. Only the public point of "ISRG Root X2" (P-384) changes, at most 96 bytes. The name
stays the same, so the throwaway authority must carry that name byte for byte. For a disposable machine only.
"""
import hashlib
import subprocess
import sys
from pathlib import Path

source, target, folder = map(Path, sys.argv[1:])
SUBJECT = (b"1\x0b0\t\x06\x03U\x04\x06\x13\x02US1)0'\x06\x03U\x04\n\x13 Internet Security Research Group"
           b"1\x150\x13\x06\x03U\x04\x03\x13\x0cISRG Root X2")
ALGORITHM = b"0\x10\x06\x07*\x86H\xce=\x02\x01\x06\x05+\x81\x04\x00\"\x03b\x00"
REAL = b"\x04\xcd\x9b\xd5\x9f\x80\x83\n\xec\tJ\xf3\x16J>\\\xcfw\xac\xdeg\x05\r\x1d\x07\xb6\xdc\x16\xfbZ\x8b\x14\xdb"


def openssl(*args):
    return subprocess.run(["openssl", *map(str, args)], check=True, capture_output=True).stdout


# Two workers that meet the same page get the same authority.
made = not folder.exists()
folder.mkdir(mode=0o700, exist_ok=True)
(folder / "ca.cnf").write_text(
    "[req]\ndistinguished_name=dn\nprompt=no\nstring_mask=default\nx509_extensions=ext\n"
    "[dn]\nC=US\nO=Internet Security Research Group\nCN=ISRG Root X2\n"
    "[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n")
if made:
    openssl("ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", folder / "ca.key")
    openssl("req", "-x509", "-new", "-sha384", "-days", "2", "-config", folder / "ca.cnf", "-key", folder / "ca.key",
            "-out", folder / "ca.crt")
certificate = openssl("x509", "-in", folder / "ca.crt", "-outform", "DER")
# The same name must be stored the same way, or the worker looks for another authority.
assert certificate.count(SUBJECT) == 2, "The throwaway authority's name is encoded differently"
info = openssl("ec", "-in", folder / "ca.key", "-pubout", "-outform", "DER")
point = info[-97:]
assert info.endswith(ALGORITHM + point) and point[0] == 4 and ALGORITHM + point in certificate

data = source.read_bytes()
places = []
at = data.find(ALGORITHM + REAL)
while at >= 0:
    places.append(at + len(ALGORITHM))
    at = data.find(ALGORITHM + REAL, at + 1)
assert len(places) == 1, f"Expected the authority once in the worker, found it {len(places)} times"
changed = data[:places[0]] + point + data[places[0] + 97:]
assert len(changed) == len(data) and ALGORITHM + REAL not in changed
target.write_bytes(changed)
target.chmod(0o755)
print("Bytes differing", sum(a != b for a, b in zip(data, changed)), "of", len(data))
print("Built file  ", hashlib.sha256(data).hexdigest())
print("Swapped file", hashlib.sha256(changed).hexdigest())

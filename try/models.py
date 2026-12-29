"""Bring models of voice's own catalog: models.py CHECKOUT FOLDER ID..."""
import hashlib, os, re, sys, urllib.request
checkout, folder, *ids = sys.argv[1:]
source = open(f"{checkout}/voice/src/models.rs").read()
defaults = {name: value for name, value in re.findall(r'pub const (DEFAULT_\w+): &str = "([^"]+)"', source)}
for wanted in ids:
    keys = [k for k, v in defaults.items() if v == wanted]
    asked = "|".join([f'"{re.escape(wanted)}"', *keys])
    spec = re.search(rf"whisper_spec\((?:{asked}), \"[^\"]*\", &(\w+)\)", source)
    spec = spec or re.search(rf"id: (?:{asked}),.*?files: &(\w+)", source, re.S)
    name = spec.group(1)
    body = re.search(rf"static {name}: .*?\];\n", source, re.S).group(0)
    found = re.findall(r'name: "([^"]+)",\s*url: "([^"]+)",\s*sha256: "([^"]+)"', body)
    assert found, (wanted, name)
    os.makedirs(f"{folder}/{wanted}", exist_ok=True)
    for file, url, sha in found:
        path = f"{folder}/{wanted}/{file}"
        urllib.request.urlretrieve(url, path)
        got = hashlib.sha256(open(path, "rb").read()).hexdigest()
        assert got == sha, (file, got, sha)
    print(wanted, [f[0] for f in found])

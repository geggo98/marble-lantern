#!/usr/bin/env -S uv --quiet run --frozen --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
#
# [tool.uv]
# exclude-newer = "2026-11-01T00:00:00Z"
# ///
"""Extract the layer A and B test vectors of the online crypto module (spec 2026-12-06-online-crypto, criteria 1 to 11).

usage: scripts/online/extract-vectors.py <out-dir>              (downloads, rewrites fixtures, MANIFEST.json, README.md)
       scripts/online/extract-vectors.py --render-only <out-dir>  (no network: rebuilds MANIFEST.json and README.md from the files on disk)
       scripts/online/extract-vectors.py --check <out-dir>        (no network, writes nothing: exit 1 if --render-only would change a file)
       `python3 -I scripts/online/extract-vectors.py <out-dir>` works too; the script needs only the standard library.

Downloads the original files from the pinned commits below, reduces them to what the tests need
(parameter set ML-KEM-1024, ML-DSA-87, AES-256-GCM with 96-bit nonce, a spread of SHA messages and so on)
and writes compact JSON fixtures plus vectors/MANIFEST.json (source URL, commit, sha256 of every
original file, sha256 and size of every fixture). The Python standard library only; no dependency.

protocol-v1.json (layer C) is not extracted: scripts/online/gen-protocol-vectors.py writes it. When the file exists,
MANIFEST.json lists it with sha256 and size, and the README carries its row, the paragraph on the ten readings
(ADR 0006) and the section "Independent implementation". Those rows of the section that only the generator knows
(source, command, date) are copied from the existing README; the sha256 and the size come from the file.
Check of idempotency: run `--check <out-dir>` (offline, exit 0 = a rerun changes nothing), also after every run of the
generator. The "Generated on" date of the README stays while the rest of the text is unchanged.

Origin: ADR 0006, "Test plan, Layer A and B": "A script extracts only the needed parameter sets into small
fixture files; each fixture records the source URL, the commit and the SHA-256 of the original file."
Rationale: the originals are 35 MB in total; the budget of the spec is 5 MB for all fixtures.
Limits: the reduction keeps the first tests per (flags, result) class, not a random sample. The ACVP
Monte Carlo (MCT) and large-message (LDT) tests of the SHA families are not extracted: the first needs the
iteration logic of the ACVP specification, the second 100 MB of input.
"""
import datetime
import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

ACVP = ("usnistgov/ACVP-Server", "c719d09ba78c58c8a2083f0967c23fafb2e088bc", "gen-val/json-files")
WYCH = ("C2SP/wycheproof", "c0cfeee0654850a5f407628a00381e6e685227cd", "testvectors_v1")
SIGS = ("lamps-wg/draft-composite-sigs", "7b2bf64dc4a7df710c19ca330adc15a4163100bb", "src")
KEM = ("lamps-wg/draft-composite-kem", "17a8c023c586666f2e2fc9ab724f739a1dd2e936", "src")
RFC = "https://www.rfc-editor.org/rfc/rfc{}.txt"

originals = {}  # url -> {sha256, bytes}


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "vector-extract/1.0"})  # csrc.nist.gov answers 403 without a User-Agent
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    originals[url] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    return data


def gh(repo, path):
    r, commit, base = repo
    return fetch(f"https://raw.githubusercontent.com/{r}/{commit}/{base}/{path}")


def acvp(name):
    return (json.loads(gh(ACVP, f"{name}/prompt.json")), json.loads(gh(ACVP, f"{name}/expectedResults.json")))


def zip_acvp(name, pick):
    """Yield (prompt group, prompt test, expected test) for the groups where pick(group) is true."""
    p, e = acvp(name)
    eg = {g["tgId"]: {t["tcId"]: t for t in g["tests"]} for g in e["testGroups"]}
    for g in p["testGroups"]:
        if pick(g):
            for t in g["tests"]:
                yield g, t, eg[g["tgId"]][t["tcId"]]


def lower(o):
    return o.lower() if isinstance(o, str) else o


def spread(items, n):
    if len(items) <= n:
        return list(items)
    return [items[round(i * (len(items) - 1) / (n - 1))] for i in range(n)]


def classes(tests, per_class=2, cap=None):
    """Keep the first per_class tests of every (flags, result) class, then cut at cap."""
    seen, out = {}, []
    for t in tests:
        k = (tuple(t.get("flags", [])), t.get("result"))
        seen[k] = seen.get(k, 0) + 1
        if seen[k] <= per_class:
            out.append(t)
    return out[:cap] if cap else out


def wy(name):
    return json.loads(gh(WYCH, name))


def wy_groups(name, keep_group, keep_test, per_class, cap):
    d = wy(name)
    groups = []
    for g in d["testGroups"]:
        if not keep_group(g):
            continue
        tests = classes([t for t in g["tests"] if keep_test(t)], per_class)
        if tests:
            groups.append({**{k: v for k, v in g.items() if k not in ("tests", "publicKeyDer", "publicKeyPem", "publicKeyJwk", "privateKeyPkcs8", "source")}, "tests": tests})
    n = 0
    out = []
    for g in groups:  # global cap on the number of tests
        take = g["tests"][: max(0, cap - n)]
        n += len(take)
        if take:
            out.append({**g, "tests": take})
    return out


# ---------- ML-KEM-1024 ----------
def mlkem():
    kg = [{"z": lower(t["z"]), "d": lower(t["d"]), "ek": lower(e["ek"]), "dk": lower(e["dk"])}
          for g, t, e in zip_acvp("ML-KEM-keyGen-FIPS203", lambda g: g["parameterSet"] == "ML-KEM-1024")][:10]
    encaps = [{"ek": lower(t["ek"]), "m": lower(t["m"]), "c": lower(e["c"]), "k": lower(e["k"])}
              for g, t, e in zip_acvp("ML-KEM-encapDecap-FIPS203", lambda g: g["parameterSet"] == "ML-KEM-1024" and g["function"] == "encapsulation")][:10]
    decaps = [{"dk": lower(t["dk"]), "c": lower(t["c"]), "k": lower(e["k"])}
              for g, t, e in zip_acvp("ML-KEM-encapDecap-FIPS203", lambda g: g["parameterSet"] == "ML-KEM-1024" and g["function"] == "decapsulation")]
    ek_check = [{"ek": lower(t["ek"]), "pass": e["testPassed"]}
                for g, t, e in zip_acvp("ML-KEM-encapDecap-FIPS203", lambda g: g["parameterSet"] == "ML-KEM-1024" and g["function"] == "encapsulationKeyCheck")]
    return {"keyGen": kg, "encaps": encaps, "decaps": decaps, "ekCheck": ek_check}


def wy_mlkem():
    keep = lambda g: g.get("parameterSet") == "ML-KEM-1024"
    return {
        "test": wy_groups("mlkem_1024_test.json", keep, lambda t: True, 2, 40),
        "encaps": wy_groups("mlkem_1024_encaps_test.json", keep, lambda t: True, 2, 40),
        "keygenSeed": wy_groups("mlkem_1024_keygen_seed_test.json", keep, lambda t: True, 3, 6),
        "semiExpandedDecaps": wy_groups("mlkem_1024_semi_expanded_decaps_test.json", keep, lambda t: True, 3, 12),
    }


# ---------- ML-DSA-87 ----------
def mldsa():
    kg = [{"seed": lower(t["seed"]), "pk": lower(e["pk"]), "sk": lower(e["sk"])}
          for g, t, e in zip_acvp("ML-DSA-keyGen-FIPS204", lambda g: g["parameterSet"] == "ML-DSA-87")][:8]
    sg = lambda g: g["parameterSet"] == "ML-DSA-87" and g["signatureInterface"] == "external" and g["preHash"] == "pure"
    siggen = [{"deterministic": g["deterministic"], "sk": lower(t["sk"]), "message": lower(t["message"]), "context": lower(t["context"]),
               "rnd": lower(t.get("rnd")), "signature": lower(e["signature"])}
              for g, t, e in zip_acvp("ML-DSA-sigGen-FIPS204", sg)]
    det = [x for x in siggen if x["deterministic"]][:6]
    hed = [x for x in siggen if not x["deterministic"]][:6]
    sv = lambda g: g["parameterSet"] == "ML-DSA-87" and g["signatureInterface"] == "external" and g["preHash"] == "pure"
    sigver = [{"pk": lower(t["pk"]), "message": lower(t["message"]), "context": lower(t["context"]), "signature": lower(t["signature"]), "pass": e["testPassed"]}
              for g, t, e in zip_acvp("ML-DSA-sigVer-FIPS204", sv)]
    return {"keyGen": kg, "sigGenDeterministic": det, "sigGenHedged": hed, "sigVer": sigver}


def wy_mldsa():
    seed = wy_groups("mldsa_87_sign_seed_test.json", lambda g: True, lambda t: "Internal" not in t["flags"] and "Randomized" not in t["flags"], 1, 12)
    verify = wy_groups("mldsa_87_verify_test.json", lambda g: True, lambda t: "msg" in t, 1, 24)
    return {"signSeed": seed, "verify": verify}


# ---------- X448, Ed448, HMAC, HKDF, AES-GCM (Wycheproof) ----------
def wy_small():
    return {
        "x448": wy_groups("x448_test.json", lambda g: True, lambda t: True, 100000, 100000),
        "ed448": wy_groups("ed448_test.json", lambda g: True, lambda t: True, 100000, 100000),
        "hmacSha512": wy_groups("hmac_sha512_test.json", lambda g: True, lambda t: True, 100000, 100000),
        "hkdfSha512": wy_groups("hkdf_sha512_test.json", lambda g: True, lambda t: True, 100000, 100000),
        "aesGcm": wy_groups("aes_gcm_test.json", lambda g: g.get("keySize") == 256 and g.get("ivSize") == 96 and g.get("tagSize") == 128, lambda t: True, 100000, 100000),
    }


GCM_ZIP = "https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/mac/gcmtestvectors.zip"


def cavp_gcm():
    """AES-256-GCM, 96-bit IV, 128-bit tag from NIST CAVP gcmtestvectors.zip (the ACVP-Server repository
    holds only a 128-bit sample of AES-GCM)."""
    import io
    import zipfile

    z = zipfile.ZipFile(io.BytesIO(fetch(GCM_ZIP)))

    def parse(name):
        rows, cfg, cur = [], {}, None
        for line in z.read(name).decode().splitlines():
            line = line.strip()
            m = re.match(r"^\[(\w+) = (\d+)\]$", line)
            if m:
                cfg[m.group(1)] = int(m.group(2))
                cur = None
                continue
            if line.startswith("Count"):
                cur = {"cfg": dict(cfg)}
                rows.append(cur)
            elif cur is not None and " = " in line or (cur is not None and line.endswith(" =")):
                k, _, v = line.partition("=")
                cur[k.strip()] = v.strip()
            elif cur is not None and line == "FAIL":
                cur["FAIL"] = True
        return [r for r in rows if r["cfg"].get("IVlen") == 96 and r["cfg"].get("Taglen") == 128]

    enc = [{"key": r["Key"], "iv": r["IV"], "aad": r.get("AAD", ""), "pt": r.get("PT", ""), "ct": r.get("CT", ""), "tag": r["Tag"]}
           for r in parse("gcmEncryptExtIV256.rsp")]
    dec_rows = parse("gcmDecrypt256.rsp")
    ok = [r for r in dec_rows if not r.get("FAIL")]
    bad = [r for r in dec_rows if r.get("FAIL")]
    dec = [{"key": r["Key"], "iv": r["IV"], "aad": r.get("AAD", ""), "ct": r.get("CT", ""), "tag": r["Tag"], "pt": r.get("PT", ""), "pass": not r.get("FAIL")}
           for r in spread(ok, 40) + spread(bad, 20)]
    return {"encrypt": spread(enc, 60), "decrypt": dec}


# ---------- ACVP hashes, HMAC ----------
def acvp_hash(name, extra=()):
    out = []
    for g, t, e in zip_acvp(name, lambda g: g["testType"] == "AFT"):
        if t["len"] % 8 == 0 and t.get("outLen", 0) % 8 == 0:  # byte-aligned input and output only
            row = {"msg": lower(t["msg"]), "len": t["len"], "md": lower(e["md"])}
            for k in extra:
                row[k] = t[k]
            out.append(row)
    out.sort(key=lambda r: r["len"])
    return spread(out, 40)


def acvp_small():
    hm = [{"key": lower(t["key"]), "msg": lower(t["msg"]), "mac": lower(e["mac"]), "macLen": t["macLen"]}
          for g, t, e in zip_acvp("HMAC-SHA2-512-2.0", lambda g: True)]
    hm = spread(hm, 40)
    return {
        "sha512": acvp_hash("SHA2-512-1.0"),
        "sha512_256": acvp_hash("SHA2-512-256-1.0"),
        "sha3_256": acvp_hash("SHA3-256-2.0"),
        "shake256": acvp_hash("SHAKE-256-FIPS202", ("outLen",)),
        "hmacSha512": hm,
        "aesGcm": cavp_gcm(),
    }


# ---------- composites ----------
def composite():
    s = json.loads(gh(SIGS, "testvectors.json"))
    k = json.loads(gh(KEM, "testvectors.json"))
    sig = next(t for t in s["tests"] if t["tcId"] == "id-MLDSA87-Ed448-SHAKE256")
    kem = next(t for t in k["tests"] if t["tcId"] == "id-MLKEM1024-X448-SHA3-256")
    return {
        "sig": {"tcId": sig["tcId"], "m": s["m"], "ctx": s["ctx"], "pk": sig["pk"], "sk": sig["sk"], "s": sig["s"], "sWithContext": sig["sWithContext"], "encoding": "base64"},
        "kem": {"tcId": kem["tcId"], "ek": kem["ek"], "dk": kem["dk"], "c": kem["c"], "k": kem["k"], "encoding": "base64"},
    }


# ---------- RFC text vectors ----------
HEX = re.compile(r"^[0-9a-fA-F]+$")


PAGE = re.compile(r"^(Josefsson & Liusvaara|Langley, et al\.|Nystrom|RFC \d+ )")


def hex_block(lines, start):
    """Concatenate the hex-only lines from index start until the first line that is not hex.
    Blank lines and page headers or footers inside a block are skipped when hex follows them."""

    def clean(line):
        return re.sub(r"\s*\(.*\)\s*$", "", line.strip()).replace(" ", "")

    def filler(line):
        return not line.strip() or bool(PAGE.match(line.strip()))

    out = ""
    i = start
    while i < len(lines):
        if filler(lines[i]):
            j = i
            while j < len(lines) and filler(lines[j]):
                j += 1
            # a page break (header or footer line) between two hex lines continues the block; a plain blank line ends it
            page_break = any(PAGE.match(lines[k].strip()) for k in range(i, j))
            if out and page_break and j < len(lines) and HEX.match(clean(lines[j]) or "g"):
                i = j
                continue
            break
        c = clean(lines[i])
        if not HEX.match(c):
            break
        out += c
        i += 1
    return out.lower(), i


def rfc7748():
    txt = fetch(RFC.format(7748)).decode()
    lines = txt.splitlines()
    sect = txt.index("5.2.  Test Vectors", txt.index("5.2.  Test Vectors") + 10)
    def after(label, frm):
        idx = frm
        while idx < len(lines) and lines[idx].strip() != label:
            idx += 1
        return hex_block(lines, idx + 1)[0], idx + 1
    # locate the X448 block: starts at the line "X448:" after "Output u-coordinate" of X25519
    first = next(i for i, l in enumerate(lines) if l.strip() == "X448:" and i > 500)
    vec = []
    pos = first
    for _ in range(2):
        s, pos = after("Input scalar:", pos)
        u, pos = after("Input u-coordinate:", pos)
        o, pos = after("Output u-coordinate:", pos)
        vec.append({"scalar": s, "u": u, "out": o})
    it_start = next(i for i, l in enumerate(lines) if l.strip() == "X448:" and i > first + 30)
    init = hex_block(lines, next(i for i, l in enumerate(lines) if "For X448:" in l) + 1)[0]
    one, p = hex_block(lines, next(i for i in range(it_start, len(lines)) if lines[i].strip() == "After one iteration:") + 1)
    thousand, p = hex_block(lines, next(i for i in range(it_start, len(lines)) if lines[i].strip() == "After 1,000 iterations:") + 1)
    dh_start = next(i for i, l in enumerate(lines) if l.startswith("6.2.  Curve448") and i > 700)
    dh = {}
    for key, label in (("a", "Alice's private key, a:"), ("A", "Alice's public key, X448(a, 5):"), ("b", "Bob's private key, b:"), ("B", "Bob's public key, X448(b, 5):"), ("K", "Their shared secret, K:")):
        idx = next(i for i in range(dh_start, len(lines)) if lines[i].strip() == label)
        dh[key] = hex_block(lines, idx + 1)[0]
    return {"function": vec, "iterations": {"start": init, "after1": one, "after1000": thousand}, "dh": dh}


def rfc8032():
    txt = fetch(RFC.format(8032)).decode()
    lines = txt.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("7.4.  Test Vectors for Ed448") and i > 1000)
    end = next(i for i, l in enumerate(lines) if l.strip().startswith("-----TEST abc") and i > start)
    out = []
    cur = None
    i = start
    while i < end:
        l = lines[i].strip()
        if l.startswith("-----"):
            cur = {"name": l[5:]}
            out.append(cur)
        elif cur is not None and l in ("SECRET KEY:", "PUBLIC KEY:", "SIGNATURE:", "CONTEXT:"):
            h, _ = hex_block(lines, i + 1)
            cur[{"SECRET KEY:": "sk", "PUBLIC KEY:": "pk", "SIGNATURE:": "sig", "CONTEXT:": "ctx"}[l]] = h
        elif cur is not None and l.startswith("MESSAGE"):
            # the message can be empty, and a page break can sit between the label and the hex
            j = i + 1
            while j < end and (not lines[j].strip() or lines[j].startswith(("Josefsson", "RFC 8032"))):
                j += 1
            h, _ = hex_block(lines, j)
            m = re.search(r"length (\d+) byte", l)
            n = int(m.group(1)) if m else None
            cur["msg"] = h if n else ""
            cur["msgLen"] = n
            assert len(cur["msg"]) == 2 * (n or 0), (cur["name"], len(cur["msg"]), n)
        i += 1
    return [c for c in out if "sk" in c and "sig" in c]


def rfc4231():
    txt = fetch(RFC.format(4231)).decode()
    lines = txt.splitlines()
    cases = []
    for n in (1, 2, 3, 4, 6, 7):  # case 5 tests truncation to 128 bits
        i = next(k for k, l in enumerate(lines) if re.match(rf"^4\.\d+\.\s+Test Case {n}$", l) and k > 150)
        j = next(k for k in range(i, len(lines)) if lines[k].strip().startswith("HMAC-SHA-512 ="))
        row = {"case": n}
        for name, key in (("Key", "key"), ("Data", "data"), ("HMAC-SHA-512", "mac")):
            idx = next(k for k in range(i, len(lines)) if re.match(rf"^\s+{re.escape(name)}\s*=?\s", lines[k]) and (name != "Key" or "Key" in lines[k]))
            first = re.sub(r"^\s+" + re.escape(name) + r"\s*=?\s*", "", lines[idx])
            first = re.sub(r"\s*\(.*\)\s*$", "", first).strip()
            block = first.replace(" ", "")
            k = idx + 1
            while k < len(lines):
                s = re.sub(r"\s*\(.*\)\s*$", "", lines[k].strip()).replace(" ", "")
                if not s or not HEX.match(s):
                    break
                block += s
                k += 1
            row[key] = block.lower()
        cases.append(row)
    return cases


README_HEAD = """# Test vectors of the online crypto module

**TL;DR:** these files are reduced extracts of outside test vectors (NIST ACVP and CAVP, Wycheproof, the RFC texts and the
two composite drafts). They are generated by `scripts/online/extract-vectors.py`; do not edit them by hand. The tests in
`web/src/online/crypto/*.test.ts` take every expected value of layers A and B from these files and never from the code under test.

Generated on {date}. The fixtures add up to {total} bytes (budget 5,000,000, checked by `static.test.ts`).

## Regenerate

```
python3 -I scripts/online/extract-vectors.py web/src/online/crypto/vectors
```

The script downloads the originals from the pinned commits below (network needed), reduces them and rewrites every file in
this directory, including this README and `MANIFEST.json`. `static.test.ts` checks that each fixture matches its sha256 in
`MANIFEST.json` and that this README names every original.

## How the extracts were reduced

Origin: ADR 0006, section "Test plan, Layer A": a script extracts only the needed parameter sets into small fixture files.
Rationale: the originals are about 35 MB; the budget is 5 MB.
Limits: the reduction is not a random sample. ML-KEM-1024, ML-DSA-87, AES-256-GCM with a 96-bit nonce and a 128-bit tag are kept;
for SHA-2, SHA-3 and HMAC a spread of 40 byte-aligned tests; for Wycheproof the first tests of every (flags, result) class.
The ACVP Monte Carlo (MCT) and large-message (LDT) tests are not extracted (MCT needs the iteration logic of the ACVP
specification, LDT needs 100 MB of input). The ACVP-Server repository holds only a 128-bit sample of AES-GCM, so
AES-256-GCM comes from NIST CAVP `gcmtestvectors.zip`. ACVP files are merged (prompt and expected result) and hex is lower-cased.

## Sources, commits and licences

| Source | Pinned commit | Licence |
|---|---|---|
| github.com/usnistgov/ACVP-Server | `{acvp}` | NIST-developed software notice in the repository README ("provided by NIST as a public service ... not subject to copyright protection within the United States"). The notice asks to keep it intact, to mark modified works and to acknowledge NIST. These fixtures are modified extracts (reduced, merged, lower-cased) of data published by NIST |
| github.com/C2SP/wycheproof | `{wy}` | Apache License 2.0 (`LICENSE` in the repository) |
| github.com/lamps-wg/draft-composite-sigs (RFC 10073) | `{sigs}` | `license.txt` of the repository: IETF Trust, BCP 78 and the Trust Legal Provisions; code components under the Simplified BSD License |
| github.com/lamps-wg/draft-composite-kem (draft-ietf-lamps-pq-composite-kem) | `{kem}` | `license.txt` of the repository: the same IETF Trust text |
| NIST CAVP `gcmtestvectors.zip` (csrc.nist.gov) | not versioned (CAVS 14.0 files of 2012) | NIST publication, public data |
| RFC 7748, RFC 8032, RFC 4231 (rfc-editor.org) | not versioned | IETF Trust, BCP 78; the hex values of the test vectors are copied from the RFC text |

The composite drafts were checked on 2026-12-06 at the commits above. Whether `draft-ietf-lamps-pq-composite-kem` has an RFC number
now, and whether it changed against draft-24, is task 50 of the spec and is not decided by these files.

## Fixtures

| File | Content | Used by |
|---|---|---|
{fixtures}
{readings}
## Original files

Every original that was downloaded, with its SHA-256 (of the bytes as downloaded):

| URL | Bytes | SHA-256 |
|---|---|---|
{originals}

{independent}"""

FIXTURE_ROLES = {
    "acvp-mlkem1024.json": ("ACVP ML-KEM-1024: keyGen, encapsulation, decapsulation (implicit rejection), encapsulation key check", "primitives.test.ts, criterion 1"),
    "wycheproof-mlkem1024.json": ("Wycheproof ML-KEM-1024: test, encaps, keygen_seed, semi_expanded_decaps", "primitives.test.ts, criterion 1"),
    "acvp-mldsa87.json": ("ACVP ML-DSA-87: keyGen, sigGen (deterministic and hedged, pure, external), sigVer", "primitives.test.ts, criterion 2"),
    "wycheproof-mldsa87.json": ("Wycheproof ML-DSA-87: sign_seed, verify", "primitives.test.ts, criterion 2"),
    "wycheproof-small.json": ("Wycheproof x448, ed448, hmac_sha512, hkdf_sha512, aes_gcm (256-bit key, 96-bit IV, 128-bit tag)", "primitives.test.ts, criteria 3, 4, 7, 8, 9; composite.test.ts, criterion 26"),
    "acvp-hash-hmac-aes.json": ("ACVP SHA2-512, SHA2-512/256, SHA3-256, SHAKE-256, HMAC-SHA2-512; NIST CAVP AES-256-GCM", "primitives.test.ts, criteria 5 to 7, 9"),
    "composite.json": ("RFC 10073 vector id-MLDSA87-Ed448-SHAKE256 and draft-24 vector id-MLKEM1024-X448-SHA3-256 (base64 as in the drafts)", "composite.test.ts, criteria 10 and 11"),
    "protocol-v1.json": ("layer C: byte-exact protocol vectors of the pairing (two SAS cases), presence and session flows from an independent implementation (`scripts/online/gen-protocol-vectors.py`)", "protocol-vectors.test.ts, criteria 19 to 21"),
    "rfc-vectors.json": ("RFC 7748 section 5.2 and 6.2 (X448), RFC 8032 section 7.4 (Ed448, Ed448 with context), RFC 4231 (HMAC-SHA-512)", "primitives.test.ts, criteria 3, 4, 7"),
}


PROTOCOL = "protocol-v1.json"

READINGS = """
Ten points of `protocol-v1.json` rest on readings that ADR 0006 did not state when the generator was written on 2026-12-07,
for example the dates of the six presence instants and the encoding of a code in `u32(sas_A)`. ADR 0006 decides each of
them since 2026-12-08, in the section that defines the value, and the file follows every decision (ADR 0006, section
"Decision log", entry of 2026-12-08).
"""

INDEPENDENT_NONE = """## Independent implementation

No fixture was produced with the code under test. The expected values come from the files above. Layer C (`protocol-v1.json`,
produced by `scripts/online/gen-protocol-vectors.py` with OpenSSL 3.5 or later) is a separate task of the generator author and is
not part of this directory yet.
"""

# Same text as `section` in scripts/online/gen-protocol-vectors.py (update_readme); keep both in step.
INDEPENDENT = """## Independent implementation

No fixture of layers A and B was produced with the code under test. The expected values come from the files above.

`protocol-v1.json` (layer C) is different: no outside source exists for the labels, field order, transcripts and
key schedule of the protocol, so it is produced by an independent implementation, written from ADR 0006 alone.

| | |
|---|---|
| Source | {source} |
| Command | {command} |
| Generated on | {generated} |
| sha256 of `protocol-v1.json` | `{sha}` |
| Size | {size} bytes |

The generator needs network on a cold cache: it downloads three pinned originals (Wycheproof `hkdf_sha512_test.json`
and the two composite draft vectors, URLs and sha256 as in the table above) for its self-checks. The output is the same
byte for byte on every run; the date above is the only part of this README that changes with a new run.
The tests of layer C take every expected value from this file and never from the code under test; the builder of the
module never edits the file or the generator (spec, criterion 22).
"""

# Rows of the table that only the generator knows. Used when no README exists yet; a rerun copies the existing rows.
GEN_DEFAULTS = {
    "source": "`scripts/online/gen-protocol-vectors.py`",
    "command": "`scripts/online/gen-protocol-vectors.py`",
    "generated": "unknown",
}


def old_row(old, label):
    # matches:  | Command | `nix shell nixpkgs#openssl_3_5 -c scripts/online/gen-protocol-vectors.py` |   ->  group 1 = the cell
    section = (old or "")[(old or "").find("## Independent implementation") % (len(old or "") + 1):]  # the generator rows live only here; the licence table also starts with "| Source |"
    m = re.search(r"^\| " + re.escape(label) + r" \| (?P<cell>.*) \|$", section, re.M)
    return m["cell"] if m else None


def render_readme(manifest, old, today):
    pins = manifest["pins"]
    names = sorted(n for n in manifest["fixtures"] if n != PROTOCOL) + ([PROTOCOL] if PROTOCOL in manifest["fixtures"] else [])
    fx = "\n".join(f"| `{n}` | {FIXTURE_ROLES[n][0]} | {FIXTURE_ROLES[n][1]} |" for n in names)
    orig = "\n".join(f"| {u} | {o['bytes']} | `{o['sha256']}` |" for u, o in sorted(manifest["originals"].items()))
    total = sum(v["bytes"] for v in manifest["fixtures"].values())
    if PROTOCOL in manifest["fixtures"]:
        p = manifest["fixtures"][PROTOCOL]
        gen = {k: old_row(old, label) or GEN_DEFAULTS[k] for k, label in (("source", "Source"), ("command", "Command"), ("generated", "Generated on"))}
        independent = INDEPENDENT.format(sha=p["sha256"], size=p["bytes"], **gen)
        readings = READINGS
    else:
        independent, readings = INDEPENDENT_NONE, ""
    def fill(date):
        return README_HEAD.format(date=date, total=total, acvp=pins["ACVP-Server"], wy=pins["wycheproof"], sigs=pins["draft-composite-sigs"], kem=pins["draft-composite-kem"], fixtures=fx, readings=readings, originals=orig, independent=independent)
    # matches:  Generated on 2026-12-06. The fixtures add up ...   ->  group 1 = 2026-12-06
    m = re.search(r"^Generated on (\d{4}-\d{2}-\d{2})\.", old or "", re.M)
    if m and fill(m[1]) == old:
        return old
    return fill(today)  # content changed, or no README yet: the date of this run


def disk_fixtures(out, extracted):
    """Manifest rows of the extracted fixtures plus protocol-v1.json when the file exists."""
    rows = {}
    for name, raw in extracted.items():
        rows[name] = {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}
    f = out / PROTOCOL
    if f.is_file():
        raw = f.read_bytes()
        rows[PROTOCOL] = {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}
    return rows


def render(out, manifest):
    """Returns {file name: text} for MANIFEST.json and README.md; writes nothing."""
    old = (out / "README.md").read_text() if (out / "README.md").is_file() else None
    return {
        "MANIFEST.json": json.dumps(manifest, indent=1, sort_keys=True) + "\n",
        "README.md": render_readme(manifest, old, datetime.date.today().isoformat()),
    }


def main(out_dir, mode="extract"):
    out = Path(out_dir)
    if mode == "extract":
        out.mkdir(parents=True, exist_ok=True)
        fixtures = {
            "acvp-mlkem1024.json": mlkem(),
            "wycheproof-mlkem1024.json": wy_mlkem(),
            "acvp-mldsa87.json": mldsa(),
            "wycheproof-mldsa87.json": wy_mldsa(),
            "wycheproof-small.json": wy_small(),
            "acvp-hash-hmac-aes.json": acvp_small(),
            "composite.json": composite(),
            "rfc-vectors.json": {"rfc7748": rfc7748(), "rfc8032Ed448": rfc8032(), "rfc4231HmacSha512": rfc4231()},
        }
        extracted = {}
        for name, data in fixtures.items():
            extracted[name] = json.dumps(data, separators=(",", ":"), sort_keys=True).encode()
            (out / name).write_bytes(extracted[name])
        manifest = {"originals": originals, "fixtures": disk_fixtures(out, extracted)}
        manifest["pins"] = {"ACVP-Server": ACVP[1], "wycheproof": WYCH[1], "draft-composite-sigs": SIGS[1], "draft-composite-kem": KEM[1]}
    else:  # --render-only, --check: originals and pins from the existing manifest, fixtures from the files on disk
        old = json.loads((out / "MANIFEST.json").read_text())
        extracted = {n: (out / n).read_bytes() for n in old["fixtures"] if n != PROTOCOL}
        manifest = {"originals": old["originals"], "pins": old["pins"], "fixtures": disk_fixtures(out, extracted)}
    texts = render(out, manifest)
    if mode == "check":
        changed = [n for n, t in texts.items() if not (out / n).is_file() or (out / n).read_text() != t]
        print("unchanged: a rerun leaves README.md and MANIFEST.json as they are" if not changed else "would change: " + ", ".join(changed), file=sys.stderr)
        return 1 if changed else 0
    for n, t in texts.items():
        (out / n).write_text(t)
    total = sum(v["bytes"] for v in manifest["fixtures"].values())
    print(f"{len(manifest['fixtures'])} fixtures, {total} bytes, {len(manifest['originals'])} original files", file=sys.stderr)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    mode = "extract"
    if len(args) == 2 and args[0] in ("--render-only", "--check"):
        mode, args = ("check" if args[0] == "--check" else "render"), args[1:]
    if len(args) != 1:
        sys.exit(__doc__)
    sys.exit(main(args[0], mode))

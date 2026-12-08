#!/usr/bin/env -S uv --quiet run --frozen --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["cryptography==50.0.2"]
#
# [tool.uv]
# exclude-newer = "2026-11-01T00:00:00Z"
# ///
"""Layer C of the online crypto test plan: protocol vectors from an independent implementation.

usage (OpenSSL 3.5 or later must be on PATH or in $OPENSSL; the system openssl of macOS is LibreSSL):
    nix shell nixpkgs#openssl_3_5 -c scripts/online/gen-protocol-vectors.py [--out-dir DIR] [--cache-dir DIR] [--no-readme]

Writes <out-dir>/protocol-v1.json (default web/src/online/crypto/vectors) and updates the section
"Independent implementation" and the row of protocol-v1.json in <out-dir>/README.md (source, command, date, sha256).
Exit codes: 0 done, 1 a self-check failed (nothing is written), 2 wrong call or no usable OpenSSL.

Origin: ADR 0006, "Test plan, Layer C", spec 2026-12-06-online-crypto, criteria 17 and 18, supply chain step 8.
Written from the ADR text alone (sections Conventions, Primitives, Randomness, Identity bundle, Invite link,
Pairing over the mailbox, SAS comparison, Pair keys and presence tokens, Signalling blobs, Session handshake,
Records, Test plan), without reading the TypeScript code of web/src/online/crypto.
Rationale: labels, field order, lengths, transcripts and the key schedule exist only in the ADR, so no outside
vector exists; this script rebuilds them byte for byte with other code than the module under test.
Limits: only as independent as its author's distance from the TypeScript code. AES-GCM is OpenSSL on both sides
(layer A tests it). The generator's HMAC core is hashlib/hmac, the HKDF is written by hand after RFC 5869 and is
checked against Wycheproof hkdf_sha512 before anything is written (criterion 18).

Independent implementations used: ML-KEM-1024 and ML-DSA-87 from the OpenSSL 3.5+ command line (genpkey hexseed,
pkeyutl -encap hexikme, pkeyutl -sign -rawin hexcontext-string deterministic:1); X448, Ed448 and AES-256-GCM from
pyca/cryptography; SHA-2, SHA-3, SHAKE256 and HMAC from hashlib/hmac.

Self-checks that run before any output is written:
  1. hand-written HKDF-SHA-512 against all valid Wycheproof hkdf_sha512 tests (pinned URL and sha256);
  2. the Info example of the ADR (105 bytes), the SAS example (FF*8 gives 551615), UTC day 20793 = 2026-12-06;
  3. the composite primitives against the draft vectors: RFC 10073 id-MLDSA87-Ed448-SHAKE256 (public key from the
     private key, both signatures verify, a changed message fails) and draft-24 id-MLKEM1024-X448-SHA3-256
     (ek from dk, k from c);
  4. every produced signature verifies, every produced length equals the length of the ADR.

JSON schema of protocol-v1.json (all byte values lower-case hex; times Unix milliseconds as numbers; 64-bit
slices of MACs as decimal strings because JSON numbers lose precision above 2^53):
  schema, version               "protocol-v1", 1
  generator                     {script, opensslVersion, cryptographyVersion}
  constants                     PREFIX (ASCII), label strings and sizes the vectors use
  signatureRnd                  32 zero bytes: every signature is the deterministic mode of FIPS 204 (ADR "Layer C")
  identities.{A,B}              inputs {mldsaSeed, edSK, installSecret}; sk, bundle, fp
  pairing[0..1]                 one object per pairing case (case 1 default; case 2: both 8-byte slices of the SAS MAC
                                at least 2^53). Fields: case, note, appUrl, createdAt, expiresAt, deadline,
                                inputs {inviteSecret, inviteKemSeed, nA, capA, offer.rnd, offer.salt, capB, answer.m,
                                answer.e, answer.rnd, answer.salt, confirm.salt, sasOkB.salt, sasOkA.salt},
                                nSearch (index of nA among the generator's candidates), invite {value, link},
                                mailboxId, mailboxIdB64url, ekInv, cA, offer {sigMessage, sigA, body, key, blob},
                                answer {ctB, ss, tp, sigB, kBody, inner, body, key, blob}, pairSecret, confirmKey,
                                sasOkKey, confirm {mac, body, key, blob}, sas {s, sliceA, sliceB, sasA, sasB, shownA,
                                shownB}, sasOkB {body, key, blob}, sasOkA {body, key, blob}
  presence                      pairCtx, pairSecret, fps, six instants with tokens per day and the subscription days;
                                subscriptionSets for n = 8 and n = 100 (inputs: contacts[{fp, pairSecret}], installSecret;
                                outputs per instant: days, T, k, tokens sorted bytewise), connectionIds of two days
  session                       inputs (pairSecret, fps, sessionId, SDP texts and fingerprints, ekSeed_I, nonce_I,
                                nonce_R, helloR.m, helloR.e, helloR.rnd, finishI.rnd, record bodies), pairCtx, psk,
                                signalling blobs (types 0x01 to 0x0A; sender, seq, sentAt, payload, body, key, blob),
                                dtlsI, dtlsR, t0, helloI, helloR, finishI, ekI, ctR, ssR, th1 to th5, sigR, sigI, finR,
                                finI, ksKeys, keyIR, keyRI, records (first three each direction, plus two close records)

Decisions where the ADR leaves room (also reported to the orchestrator as adrAmbiguities; the vectors follow
the reading named here):
  - M' of the composite signature: len(ctx) is one byte (RFC 10073); the ML-DSA context is the Label.
  - u32(sas_A), u32(sas_B) in the SAS confirmations encode the numeric value of the code, not its digits.
  - The six presence instants run across midnight: three on day 20793 (2026-12-06), three from 2026-12-07 00:00:00.000.
  - The contacts of the n = 8 and n = 100 subscription sets are generated with random-looking fingerprints
    and pair secrets of their own (not real fingerprints); the own identity is identity A.
"""
import argparse
import base64
import datetime
import hashlib
import hmac
import importlib.metadata
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed448 import Ed448PrivateKey, Ed448PublicKey
from cryptography.hazmat.primitives.asymmetric.x448 import X448PrivateKey, X448PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

REPO = Path(__file__).resolve().parents[2]
SCRIPT_REL = "scripts/online/gen-protocol-vectors.py"

# --- pinned outside inputs (URL and sha256 from vectors/README.md, "Original files") -----------------------------
WYCH = "https://raw.githubusercontent.com/C2SP/wycheproof/c0cfeee0654850a5f407628a00381e6e685227cd/testvectors_v1/"
PINNED = {
    "hkdf_sha512_test.json": (WYCH + "hkdf_sha512_test.json",
                              "bb9a21f4e86041caf5d7792b030349f8ff289087f195b2fbc0fc0afc39deca6f"),
    "composite-kem.json": ("https://raw.githubusercontent.com/lamps-wg/draft-composite-kem/"
                           "17a8c023c586666f2e2fc9ab724f739a1dd2e936/src/testvectors.json",
                           "857fbec704b341f82eafe9c1de6a73dbb18ff250da1299175a3934944b988800"),
    "composite-sigs.json": ("https://raw.githubusercontent.com/lamps-wg/draft-composite-sigs/"
                            "7b2bf64dc4a7df710c19ca330adc15a4163100bb/src/testvectors.json",
                            "a60f697f9fd94c3cd5e4501a40c4396d9a9ffc7cf0f8a1ddd87dedbb46a7abf0"),
}

PREFIX = b"marble-lantern/online/v1/"
assert len(PREFIX) == 25
SIG_PREFIX = b"CompositeAlgorithmSignatures2025"
SIG_LABEL = b"COMPSIG-MLDSA87-Ed448-SHAKE256"
KEM_LABEL = b"MLKEM1024-X448"
ZERO12 = bytes(12)
ZERO32 = bytes(32)
DAY_MS = 86_400_000


class SelfCheckError(Exception):
    pass


def check(cond, msg):
    if not cond:
        raise SelfCheckError(msg)


def log(msg):
    print(f"[gen-protocol-vectors] {msg}", file=sys.stderr, flush=True)


# --- integers and primitives --------------------------------------------------------------------------------------
def u8(x): return struct.pack(">B", x)
def u16(x): return struct.pack(">H", x)
def u32(x): return struct.pack(">I", x)
def u64(x): return struct.pack(">Q", x)
def be64(b):
    check(len(b) == 8, "be64 needs 8 bytes")
    return int.from_bytes(b, "big")


def H(*parts): return hashlib.sha512(b"".join(parts)).digest()
def sha512_256(*parts): return hashlib.new("sha512_256", b"".join(parts)).digest()
def sha3_256(*parts): return hashlib.sha3_256(b"".join(parts)).digest()
def shake256(m, n): return hashlib.shake_256(m).digest(n)
def MAC(key, msg): return hmac.new(key, msg, hashlib.sha512).digest()


def hkdf_sha512(ikm, salt, info, length):
    """RFC 5869 with SHA-512, by hand on top of HMAC."""
    check(length <= 255 * 64, "hkdf length")
    prk = MAC(salt if salt else bytes(64), ikm)
    okm, t, i = b"", b"", 1
    while len(okm) < length:
        t = MAC(prk, t + info + bytes([i]))
        okm += t
        i += 1
    return okm[:length]


def info_of(label, ctx, length):
    lab = label.encode() if isinstance(label, str) else label
    check(len(lab) <= 230 and len(ctx) <= 255, "Info bounds")
    return u16(length) + u8(25 + len(lab)) + PREFIX + lab + u8(len(ctx)) + ctx


def KDF(ikm, salt, label, ctx, length):
    return hkdf_sha512(ikm, salt, info_of(label, ctx, length), length)


def seal(root, label, ctx, header, extra_aad, body, salt):
    """The ADR's sealDerand: blob = header || salt || AEAD(k, 0^12, body, header || salt || extraAad)."""
    check(len(salt) == 32, "salt length")
    k = KDF(root, salt, label, ctx, 32)
    blob = header + salt + AESGCM(k).encrypt(ZERO12, body, header + salt + extra_aad)
    return blob, k


def unseal(k, blob, header_len, extra_aad):
    return AESGCM(k).decrypt(ZERO12, blob[header_len + 32:], blob[:header_len + 32] + extra_aad)


def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def b64d(s): return base64.b64decode(s)


# --- OpenSSL 3.5+ for ML-KEM-1024 and ML-DSA-87 --------------------------------------------------------------------
class OpenSSL:
    def __init__(self, exe, tmp):
        self.exe, self.tmp = exe, Path(tmp)
        self.n = 0
        out = subprocess.run([exe, "version"], capture_output=True, text=True, check=True).stdout.strip()
        m = re.match(r"OpenSSL (\d+)\.(\d+)", out)
        if not m or (int(m[1]), int(m[2])) < (3, 5):
            raise RuntimeError(f"OpenSSL 3.5 or later needed, found: {out!r}")
        self.version = out
        self._keys = {}

    def run(self, *args):
        r = subprocess.run([self.exe, *args], capture_output=True)
        return r

    def tmpfile(self, data=b""):
        self.n += 1
        p = self.tmp / f"f{self.n}"
        p.write_bytes(data)
        return str(p)

    def key(self, alg, seed):
        """Private key file from a seed; returns (path, raw public key, SPKI prefix)."""
        ck = (alg, seed)
        if ck in self._keys:
            return self._keys[ck]
        pem = self.tmpfile()
        r = self.run("genpkey", "-algorithm", alg, "-pkeyopt", f"hexseed:{seed.hex()}", "-out", pem)
        check(r.returncode == 0, f"genpkey {alg}: {r.stderr.decode()}")
        der = self.run("pkey", "-in", pem, "-pubout", "-outform", "DER")
        check(der.returncode == 0, "pkey -pubout")
        size = {"ML-DSA-87": 2592, "ML-KEM-1024": 1568}[alg]
        pk = der.stdout[-size:]
        self._keys[ck] = (pem, pk, der.stdout[:-size])
        return self._keys[ck]

    # ML-DSA-87
    def mldsa_pk(self, seed): return self.key("ML-DSA-87", seed)[1]

    def mldsa_sign(self, seed, msg, ctx):
        pem = self.key("ML-DSA-87", seed)[0]
        out = self.tmpfile()
        r = self.run("pkeyutl", "-sign", "-inkey", pem, "-rawin", "-in", self.tmpfile(msg), "-out", out,
                     "-pkeyopt", "deterministic:1", "-pkeyopt", f"hexcontext-string:{ctx.hex()}")
        check(r.returncode == 0, f"ML-DSA sign: {r.stderr.decode()}")
        sig = Path(out).read_bytes()
        check(len(sig) == 4627, f"ML-DSA-87 signature length {len(sig)}")
        return sig

    def mldsa_verify(self, pk, msg, sig, ctx):
        prefix = self.key("ML-DSA-87", ZERO32)[2]
        der = self.tmpfile(prefix + pk)
        r = self.run("pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", der, "-rawin",
                     "-in", self.tmpfile(msg), "-sigfile", self.tmpfile(sig),
                     "-pkeyopt", f"hexcontext-string:{ctx.hex()}")
        return r.returncode == 0

    # ML-KEM-1024
    def mlkem_ek(self, seed64): return self.key("ML-KEM-1024", seed64)[1]

    def mlkem_encaps(self, ek, m32):
        prefix = self.key("ML-KEM-1024", bytes(64))[2]
        der = self.tmpfile(prefix + ek)
        ct, ss = self.tmpfile(), self.tmpfile()
        r = self.run("pkeyutl", "-encap", "-pubin", "-keyform", "DER", "-inkey", der,
                     "-pkeyopt", f"hexikme:{m32.hex()}", "-out", ct, "-secret", ss)
        check(r.returncode == 0, f"ML-KEM encaps: {r.stderr.decode()}")
        return Path(ct).read_bytes(), Path(ss).read_bytes()

    def mlkem_decaps(self, seed64, ct):
        pem = self.key("ML-KEM-1024", seed64)[0]
        ss = self.tmpfile()
        r = self.run("pkeyutl", "-decap", "-inkey", pem, "-in", self.tmpfile(ct), "-secret", ss)
        check(r.returncode == 0, f"ML-KEM decaps: {r.stderr.decode()}")
        return Path(ss).read_bytes()


# --- composite signature (RFC 10073, id-MLDSA87-Ed448-SHAKE256) and composite KEM (draft-24) ----------------------
class Comp:
    def __init__(self, ossl):
        self.o = ossl

    @staticmethod
    def ed_pub(sk57): return Ed448PrivateKey.from_private_bytes(sk57).public_key().public_bytes_raw()

    def sig_pk(self, sk89):
        check(len(sk89) == 89, "sk length")
        return self.o.mldsa_pk(sk89[:32]) + self.ed_pub(sk89[32:])

    @staticmethod
    def m_prime(m, ctx):
        check(len(ctx) <= 255, "ctx length")
        return SIG_PREFIX + SIG_LABEL + u8(len(ctx)) + ctx + shake256(m, 64)

    def sign_derand(self, sk89, m, ctx, rnd32):
        check(rnd32 == ZERO32, "this generator only produces the deterministic mode (rnd = 32 zero bytes)")
        mp = self.m_prime(m, ctx)
        a = self.o.mldsa_sign(sk89[:32], mp, SIG_LABEL)
        b = Ed448PrivateKey.from_private_bytes(sk89[32:]).sign(mp)
        check(len(b) == 114, "Ed448 signature length")
        return a + b

    def verify(self, pk2649, m, sig, ctx):
        if len(pk2649) != 2649 or len(sig) != 4741:
            return False
        mp = self.m_prime(m, ctx)
        ok1 = self.o.mldsa_verify(pk2649[:2592], mp, sig[:4627], SIG_LABEL)
        try:
            Ed448PublicKey.from_public_bytes(pk2649[2592:]).verify(sig[4627:], mp)
            ok2 = True
        except Exception:
            ok2 = False
        return ok1 and ok2

    # KEM
    def kem_keygen(self, seed120):
        check(len(seed120) == 120, "dk seed length")
        x_pk = X448PrivateKey.from_private_bytes(seed120[64:]).public_key().public_bytes_raw()
        return self.o.mlkem_ek(seed120[:64]) + x_pk

    @staticmethod
    def kem_combine(mlkem_ss, trad_ss, e_pub, x_pk):
        return sha3_256(mlkem_ss, trad_ss, e_pub, x_pk, KEM_LABEL)

    def encaps_derand(self, ek, m32, e56):
        check(len(ek) == 1624 and len(m32) == 32 and len(e56) == 56, "encaps sizes")
        ml_ct, ml_ss = self.o.mlkem_encaps(ek[:1568], m32)
        x_pk = ek[1568:]
        e_priv = X448PrivateKey.from_private_bytes(e56)
        e_pub = e_priv.public_key().public_bytes_raw()
        trad_ss = e_priv.exchange(X448PublicKey.from_public_bytes(x_pk))
        return ml_ct + e_pub, self.kem_combine(ml_ss, trad_ss, e_pub, x_pk)

    def decaps(self, seed120, ct):
        check(len(ct) == 1624, "ct length")
        ml_ss = self.o.mlkem_decaps(seed120[:64], ct[:1568])
        x_priv = X448PrivateKey.from_private_bytes(seed120[64:])
        x_pk = x_priv.public_key().public_bytes_raw()
        trad_ss = x_priv.exchange(X448PublicKey.from_public_bytes(ct[1568:]))
        return self.kem_combine(ml_ss, trad_ss, ct[1568:], x_pk)


# --- self-checks ----------------------------------------------------------------------------------------------------
def fetch_pinned(cache_dir, name):
    url, sha = PINNED[name]
    p = Path(cache_dir) / name
    if not p.exists() or hashlib.sha256(p.read_bytes()).hexdigest() != sha:
        p.parent.mkdir(parents=True, exist_ok=True)
        log(f"download {url}")
        with urllib.request.urlopen(url, timeout=60) as r:
            data = r.read()
        check(hashlib.sha256(data).hexdigest() == sha, f"sha256 of {name} differs from the pinned value")
        p.write_bytes(data)
    return json.loads(p.read_bytes())


def selfcheck_hkdf(cache_dir):
    doc = fetch_pinned(cache_dir, "hkdf_sha512_test.json")
    n = 0
    for g in doc["testGroups"]:
        for t in g["tests"]:
            if t["result"] != "valid":
                continue
            out = hkdf_sha512(bytes.fromhex(t["ikm"]), bytes.fromhex(t["salt"]), bytes.fromhex(t["info"]), t["size"])
            check(out.hex() == t["okm"], f"HKDF-SHA-512 differs from Wycheproof test {t['tcId']}")
            n += 1
    check(n > 0, "no Wycheproof HKDF test was run")
    log(f"HKDF-SHA-512: {n} Wycheproof tests pass")


def selfcheck_adr_examples():
    c = bytes(range(68))
    info = info_of("presence", c, 16)
    check(len(info) == 105 and info[:3] == bytes([0, 16, 33]) and info[36] == 68, "ADR Info example")
    check(be64(b"\xff" * 8) % 1_000_000 == 551615, "ADR SAS example")
    day = datetime.datetime.fromtimestamp(20793 * 86400, datetime.UTC)
    check((day.year, day.month, day.day) == (2026, 12, 6), "UTC day 20793")
    log("ADR worked examples hold (Info 105 bytes, SAS 551 615, day 20793)")


def selfcheck_composites(comp, cache_dir):
    kem = fetch_pinned(cache_dir, "composite-kem.json")
    t = next(t for t in kem["tests"] if t["tcId"] == "id-MLKEM1024-X448-SHA3-256")
    dk, ek, c, k = (b64d(t[x]) for x in ("dk", "ek", "c", "k"))
    check(len(dk) == 120 and len(ek) == 1624 and len(c) == 1624, "draft KEM vector sizes")
    check(comp.kem_keygen(dk) == ek, "composite KEM: ek from dk differs from the draft vector")
    check(comp.decaps(dk, c) == k, "composite KEM: decapsulated secret differs from the draft vector")
    sigs = fetch_pinned(cache_dir, "composite-sigs.json")
    t = next(t for t in sigs["tests"] if t["tcId"] == "id-MLDSA87-Ed448-SHAKE256")
    m, ctx = b64d(sigs["m"]), b64d(sigs["ctx"])
    sk, pk = b64d(t["sk"]), b64d(t["pk"])
    check(comp.sig_pk(sk) == pk, "composite signature: public key from the private key differs from RFC 10073")
    check(comp.verify(pk, m, b64d(t["s"]), b""), "composite signature of RFC 10073 does not verify (empty context)")
    check(comp.verify(pk, m, b64d(t["sWithContext"]), ctx), "composite signature of RFC 10073 does not verify (context)")
    check(not comp.verify(pk, m + b"x", b64d(t["s"]), b""), "a changed message must not verify")
    log("composite KEM and composite signature agree with the draft vectors")


# --- fixed inputs ---------------------------------------------------------------------------------------------------
class Inputs:
    """Every random input has a name; values derive from SHAKE256 over a fixed tag, and are all listed in the file."""

    def __init__(self):
        self.tag = b"marble-lantern layer C fixed inputs v1\x00"

    def __call__(self, name, n):
        return shake256(self.tag + name.encode(), n)


FX = Inputs()
HX = lambda b: b.hex()


# --- identity -------------------------------------------------------------------------------------------------------
def make_identity(comp, who):
    inp = {"mldsaSeed": FX(f"identity{who}.mldsaSeed", 32), "edSK": FX(f"identity{who}.edSK", 57),
           "installSecret": FX(f"identity{who}.installSecret", 32)}
    sk = inp["mldsaSeed"] + inp["edSK"]
    pk = comp.sig_pk(sk)
    bundle = b"\x01\x01" + pk
    check(len(bundle) == 2651 and len(sk) == 89, "bundle or sk length")
    return {"inputs": inp, "sk": sk, "bundle": bundle, "fp": sha512_256(PREFIX, b"fingerprint", bundle)}


def identity_json(i):
    return {"inputs": {k: HX(v) for k, v in i["inputs"].items()}, "sk": HX(i["sk"]), "bundle": HX(i["bundle"]),
            "fp": HX(i["fp"])}


# --- pairing --------------------------------------------------------------------------------------------------------
def sas_codes(tp, n_a):
    s = MAC(n_a, PREFIX + b"sas" + tp)
    sa, sb = be64(s[0:8]), be64(s[8:16])
    return s, sa, sb, sa % 1_000_000, sb % 1_000_000


def group(code):
    d = f"{code:06d}"
    return f"{d[:3]} {d[3:]}"


def pairing(comp, A, B, case, created_at, app_url, n_a, n_index, rnd0):
    P = lambda name, n: FX(f"pairing{case}.{name}", n)
    inp = {"inviteSecret": P("inviteSecret", 32), "inviteKemSeed": P("inviteKemSeed", 120), "nA": n_a,
           "capA": P("capA", 32), "offer.rnd": rnd0, "offer.salt": P("offer.salt", 32), "capB": P("capB", 32),
           "answer.m": P("answer.m", 32), "answer.e": P("answer.e", 56), "answer.rnd": rnd0,
           "answer.salt": P("answer.salt", 32), "confirm.salt": P("confirm.salt", 32),
           "sasOkB.salt": P("sasOkB.salt", 32), "sasOkA.salt": P("sasOkA.salt", 32)}
    invite_secret = inp["inviteSecret"]
    mailbox_id = KDF(invite_secret, b"", "mailbox id", b"", 32)
    invite_value = "v1." + b64u(A["fp"] + invite_secret)
    check(len(invite_value) == 89, "invite value length")
    expires_at = created_at + DAY_MS
    deadline = expires_at + DAY_MS

    # step 1: offer
    ek_inv = comp.kem_keygen(inp["inviteKemSeed"])
    c_a = H(PREFIX, b"sas commit", inp["nA"])
    body_head = A["bundle"] + ek_inv + u64(expires_at) + c_a
    check(len(body_head) == 4347, "offer body head length")
    sig_msg = mailbox_id + body_head
    sig_a = comp.sign_derand(A["sk"], sig_msg, PREFIX + b"offer", inp["offer.rnd"])
    offer_body = body_head + sig_a
    check(len(offer_body) == 9088, "offer body length")
    offer_blob, offer_key = seal(invite_secret, "offer key", mailbox_id, b"\x01\x41", mailbox_id, offer_body,
                                 inp["offer.salt"])
    check(len(offer_blob) == 9138, "offer blob length")

    # step 2: answer
    ct_b, ss = comp.encaps_derand(ek_inv, inp["answer.m"], inp["answer.e"])
    tp = H(PREFIX, b"pair transcript", mailbox_id, A["bundle"], ek_inv, u64(expires_at), c_a, B["bundle"], ct_b)
    sig_b = comp.sign_derand(B["sk"], tp, PREFIX + b"answer", inp["answer.rnd"])
    k_body = KDF(ss, invite_secret, "answer body", mailbox_id + H(ct_b), 32)
    pair_secret = KDF(ss, invite_secret, "pair secret", tp, 32)
    confirm_key = KDF(ss, invite_secret, "pair confirm", tp, 64)
    sas_ok_key = KDF(ss, invite_secret, "pair sas ok", tp, 64)
    inner = AESGCM(k_body).encrypt(ZERO12, B["bundle"] + sig_b, b"")
    answer_body = ct_b + inner
    check(len(inner) == 7408 and len(answer_body) == 9032, "answer body length")
    answer_blob, answer_key = seal(invite_secret, "answer key", mailbox_id, b"\x01\x42", mailbox_id, answer_body,
                                   inp["answer.salt"])
    check(len(answer_blob) == 9082, "answer blob length")

    # step 3: confirm
    confirm_mac = MAC(confirm_key, tp + inp["nA"])
    confirm_body = inp["nA"] + confirm_mac
    confirm_blob, confirm_k = seal(ss, "confirm key", mailbox_id + tp, b"\x01\x43", mailbox_id, confirm_body,
                                   inp["confirm.salt"])
    check(len(confirm_body) == 96 and len(confirm_blob) == 146, "confirm length")

    # SAS
    s, slice_a, slice_b, sas_a, sas_b = sas_codes(tp, inp["nA"])
    ok_b_body = MAC(sas_ok_key, PREFIX + b"sas ok invitee" + tp + u32(sas_a) + u32(sas_b))
    ok_a_body = MAC(sas_ok_key, PREFIX + b"sas ok inviter" + tp + u32(sas_a) + u32(sas_b))
    ok_b_blob, ok_b_key = seal(ss, "sas ok key", mailbox_id + tp, b"\x01\x44", mailbox_id, ok_b_body,
                               inp["sasOkB.salt"])
    ok_a_blob, ok_a_key = seal(ss, "sas ok key", mailbox_id + tp, b"\x01\x45", mailbox_id, ok_a_body,
                               inp["sasOkA.salt"])
    check(len(ok_b_blob) == 114 and len(ok_a_blob) == 114, "sasOk blob length")

    # round trips and verifications
    check(comp.verify(A["bundle"][2:], sig_msg, sig_a, PREFIX + b"offer"), "sig_A does not verify")
    check(comp.verify(B["bundle"][2:], tp, sig_b, PREFIX + b"answer"), "sig_B does not verify")
    check(unseal(offer_key, offer_blob, 2, mailbox_id) == offer_body, "offer round trip")
    check(unseal(answer_key, answer_blob, 2, mailbox_id) == answer_body, "answer round trip")
    check(comp.decaps(inp["inviteKemSeed"], ct_b) == ss, "ML-KEM+X448 decapsulation of ct_B differs from ss")

    return {
        "case": case, "appUrl": app_url, "createdAt": created_at, "expiresAt": expires_at, "deadline": deadline,
        "inputs": {k: HX(v) for k, v in inp.items()}, "nSearch": n_index,
        "invite": {"value": invite_value, "link": f"{app_url}join/#i={invite_value}"},
        "mailboxId": HX(mailbox_id), "mailboxIdB64url": b64u(mailbox_id), "ekInv": HX(ek_inv), "cA": HX(c_a),
        "offer": {"sigMessage": HX(sig_msg), "sigA": HX(sig_a), "body": HX(offer_body), "key": HX(offer_key),
                  "blob": HX(offer_blob)},
        "answer": {"ctB": HX(ct_b), "ss": HX(ss), "tp": HX(tp), "sigB": HX(sig_b), "kBody": HX(k_body),
                   "inner": HX(inner), "body": HX(answer_body), "key": HX(answer_key), "blob": HX(answer_blob)},
        "pairSecret": HX(pair_secret), "confirmKey": HX(confirm_key), "sasOkKey": HX(sas_ok_key),
        "confirm": {"mac": HX(confirm_mac), "body": HX(confirm_body), "key": HX(confirm_k),
                    "blob": HX(confirm_blob)},
        "sas": {"s": HX(s), "sliceA": str(slice_a), "sliceB": str(slice_b), "sasA": sas_a, "sasB": sas_b,
                "shownA": group(sas_a), "shownB": group(sas_b)},
        "sasOkB": {"body": HX(ok_b_body), "key": HX(ok_b_key), "blob": HX(ok_b_blob)},
        "sasOkA": {"body": HX(ok_a_body), "key": HX(ok_a_key), "blob": HX(ok_a_blob)},
    }, pair_secret


def search_pairing(comp, A, B, case, created_at, app_url, rnd0, predicate, what):
    for i in range(10_000):
        n_a = FX(f"pairing{case}.nA.{i}", 32)
        # cheap pre-check is impossible: TP (and so the codes) depends on n_A through c_A, so build the pairing
        doc, secret = pairing(comp, A, B, case, created_at, app_url, n_a, i, rnd0)
        s = bytes.fromhex(doc["sas"]["s"])
        sa, sb = be64(s[:8]), be64(s[8:16])
        if predicate(sa, sb, doc["sas"]["sasA"], doc["sas"]["sasB"]):
            log(f"pairing case {case}: n_A candidate {i} gives {what}: codes {doc['sas']['shownA']} / {doc['sas']['shownB']}")
            return doc, secret
    raise SelfCheckError(f"no n_A found for {what}")


# --- presence -------------------------------------------------------------------------------------------------------
def pair_ctx(fp1, fp2):
    lo, hi = sorted([fp1, fp2])
    return lo + hi


def token(pair_secret, ctx, d): return KDF(pair_secret, b"", "presence", ctx + u32(d), 16)
def pad_token(install, d, j): return KDF(install, b"", "presence padding", u32(d) + u16(j), 16)
def conn_id(install, d): return KDF(install, b"", "connection id", u32(d), 16)


def window_days(t_ms):
    d, tod = divmod(t_ms, DAY_MS)
    days = [d]
    if tod >= 23 * 3_600_000 + 50 * 60_000:
        days.append(d + 1)
    if tod < 10 * 60_000:
        days.append(d - 1)
    return d, days


def presence_section(A, B, pair_secret, install):
    base = 20793 * DAY_MS
    # explicit instants: three on day 20793 (2026-12-06), three on day 20794 (2026-12-07)
    inst = [
        ("2026-12-06T23:49:59.999Z", base + 23 * 3_600_000 + 49 * 60_000 + 59_999),
        ("2026-12-06T23:50:00.000Z", base + 23 * 3_600_000 + 50 * 60_000),
        ("2026-12-06T23:59:59.999Z", base + DAY_MS - 1),
        ("2026-12-07T00:00:00.000Z", base + DAY_MS),
        ("2026-12-07T00:09:59.999Z", base + DAY_MS + 9 * 60_000 + 59_999),
        ("2026-12-07T00:10:00.000Z", base + DAY_MS + 10 * 60_000),
    ]
    for label, t in inst:
        want = datetime.datetime.fromisoformat(label.replace("Z", "+00:00")).timestamp() * 1000
        check(round(want) == t, f"instant {label}")
    ctx = pair_ctx(A["fp"], B["fp"])
    pair_rows = []
    for label, t in inst:
        d, days = window_days(t)
        pair_rows.append({"utc": label, "unixMillis": t, "day": d, "subscribedDays": days,
                          "tokens": {str(x): HX(token(pair_secret, ctx, x)) for x in days}})

    sets = []
    for n in (8, 100):
        contacts = [{"fp": FX(f"presence.n{n}.contact{i}.fp", 32), "pairSecret": FX(f"presence.n{n}.contact{i}.pairSecret", 32)}
                    for i in range(n)]
        T = 8 * math.ceil(n / 8)
        k = T - n
        rows = []
        for label, t in inst:
            d, days = window_days(t)
            toks = []
            for day in days:
                for c in contacts:
                    toks.append(token(c["pairSecret"], pair_ctx(A["fp"], c["fp"]), day))
                for j in range(k):
                    toks.append(pad_token(install, day, j))
            toks.sort()
            check(len(toks) == T * len(days) and len(set(toks)) == len(toks), "subscription set size")
            rows.append({"utc": label, "unixMillis": t, "days": days, "slots": T, "paddingSlots": k,
                         "tokens": [HX(x) for x in toks]})
        sets.append({"n": n, "ownFp": HX(A["fp"]), "installSecret": HX(install),
                     "contacts": [{"fp": HX(c["fp"]), "pairSecret": HX(c["pairSecret"])} for c in contacts],
                     "T": T, "k": k, "instants": rows})
    # ADR, Test plan: the sets are "equal at 23:59:59.999 and 00:00:00.000": both cover days 20793 and 20794.
    for s in sets:
        check(s["instants"][2]["tokens"] == s["instants"][3]["tokens"],
              "ADR says the sets at 23:59:59.999 and 00:00:00.000 are equal")
    return {
        "pairCtx": HX(ctx), "pairSecret": HX(pair_secret), "fpA": HX(A["fp"]), "fpB": HX(B["fp"]),
        "pairInstants": pair_rows, "subscriptionSets": sets,
        "connectionIds": {"installSecret": HX(install),
                          "days": [{"day": d, "connId": HX(conn_id(install, d))} for d in (20793, 20794)]},
    }


# --- session --------------------------------------------------------------------------------------------------------
def fp_set(sdp_text):
    entries = set()
    for line in sdp_text.split("\r\n"):
        m = re.match(r"^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)$", line)
        if m:
            alg = m[1].lower()
            digest = bytes.fromhex(m[2].replace(":", ""))
            check({"sha-256": 32, "sha-384": 48, "sha-512": 64}[alg] == len(digest), "digest length")
            entries.add(u8(len(alg)) + alg.encode() + u8(len(digest)) + digest)
    check(entries, "no fingerprint")
    ent = sorted(entries)
    return u8(len(ent)) + b"".join(ent)


def colon(b): return ":".join(f"{x:02X}" for x in b)


def sdp(kind, fps, ufrag):
    """fps: list of (placement, alg, digest); placement 'session' or 'media'."""
    head = ["v=0", "o=- 4611731400430051336 2 IN IP4 127.0.0.1", "s=-", "t=0 0"]
    media = ["m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0", f"a=ice-ufrag:{ufrag}",
             "a=ice-pwd:" + "0123456789abcdefghijklmn", "a=setup:actpass" if kind == "offer" else "a=setup:active",
             "a=mid:0", "a=sctp-port:5000"]
    for where, alg, dg in fps:
        (head if where == "session" else media).append(f"a=fingerprint:{alg} {colon(dg)}")
    return "\r\n".join(head + media) + "\r\n"


def session_section(comp, A, B, pair_secret):
    I, R = A, B
    S = lambda name, n: FX(f"session.{name}", n)
    ctx = pair_ctx(I["fp"], R["fp"])
    low_is_I = I["fp"] < R["fp"]
    psk = KDF(pair_secret, b"", "session psk", ctx, 64)
    session_id = S("sessionId", 16)
    d_i = {"sha-256": S("dtls.I.sha256", 32), "sha-384": S("dtls.I.sha384", 48)}
    d_r = {"sha-256": S("dtls.R.sha256", 32), "sha-512": S("dtls.R.sha512", 64)}
    # offer: sha-384 before sha-256 at session level, sha-256 repeated at media level (duplicate), so the set must
    # be sorted and de-duplicated; answer: sha-512 before sha-256, one at session and one at media level
    sdp_offer = sdp("offer", [("session", "sha-384", d_i["sha-384"]), ("session", "sha-256", d_i["sha-256"]),
                              ("media", "sha-256", d_i["sha-256"])], "iufrag1")
    sdp_answer = sdp("answer", [("session", "sha-512", d_r["sha-512"]), ("media", "sha-256", d_r["sha-256"])],
                     "rufrag1")
    sdp_restart_offer = sdp("offer", [("session", "sha-384", d_i["sha-384"]), ("media", "sha-256", d_i["sha-256"])],
                            "iufrag2")
    sdp_restart_answer = sdp("answer", [("session", "sha-512", d_r["sha-512"]), ("media", "sha-256", d_r["sha-256"])],
                             "rufrag2")
    dtls_i, dtls_r = fp_set(sdp_offer), fp_set(sdp_answer)
    check(fp_set(sdp_restart_offer) == dtls_i and fp_set(sdp_restart_answer) == dtls_r, "restart sets equal first sets")

    # --- signalling blobs
    candidate = ('{"candidate":"candidate:1 1 udp 2122260223 192.0.2.10 54321 typ host generation 0",'
                 '"sdpMid":"0","sdpMLineIndex":0,"usernameFragment":"iufrag1"}')
    candidate_r = ('{"candidate":"candidate:2 1 udp 2122260223 198.51.100.7 40000 typ host generation 0",'
                   '"sdpMid":"0","sdpMLineIndex":0,"usernameFragment":"rufrag1"}')
    probe_a, probe_b = S("probe.ping", 16), S("probe.pong", 16)
    t0_ms = 20794 * DAY_MS + 7_200_000
    sig_plan = [  # type, sender, sessionId, seq, payload
        (0x01, "I", session_id, 0, sdp_offer), (0x02, "R", session_id, 0, sdp_answer),
        (0x03, "I", session_id, 1, candidate), (0x03, "R", session_id, 1, candidate_r),
        (0x04, "I", session_id, 2, ""), (0x04, "R", session_id, 2, ""),
        (0x06, "I", session_id, 3, sdp_restart_offer), (0x07, "R", session_id, 3, sdp_restart_answer),
        (0x08, "R", session_id, 4, ""), (0x05, "I", session_id, 4, ""), (0x05, "R", session_id, 5, ""),
        (0x09, "I", probe_a, 0, ""), (0x0A, "R", probe_a, 0, ""),
        (0x09, "R", probe_b, 0, ""), (0x0A, "I", probe_b, 0, ""),
    ]
    sig_blobs = []
    for idx, (typ, sender, sid, seq, payload) in enumerate(sig_plan):
        sender_fp = I["fp"] if sender == "I" else R["fp"]
        direction = "signal low-high" if sender_fp == min(I["fp"], R["fp"]) else "signal high-low"
        salt = S(f"signal.{idx}.salt", 32)
        sent_at = t0_ms + 1000 * idx + 123
        body = u8(typ) + sid + u64(sent_at) + u32(seq) + payload.encode()
        blob, key = seal(pair_secret, direction, ctx, b"\x01\x51", b"", body, salt)
        check(len(blob) == 79 + len(payload.encode()), "signalling blob length")
        check(unseal(key, blob, 2, b"") == body, "signalling round trip")
        sig_blobs.append({"index": idx, "type": typ, "typeHex": f"0x{typ:02X}", "sender": sender,
                          "direction": direction, "salt": HX(salt), "sessionId": HX(sid), "sentAt": sent_at,
                          "seq": seq, "payload": payload, "body": HX(body), "key": HX(key), "blob": HX(blob)})
    check({b["type"] for b in sig_blobs} == set(range(1, 11)), "all signalling types 1..10 present")

    # --- handshake
    ek_seed_i = S("ekSeed_I", 120)
    nonce_i, nonce_r = S("nonce_I", 32), S("nonce_R", 32)
    m_r, e_r = S("helloR.m", 32), S("helloR.e", 56)
    rnd_r, rnd_i = ZERO32, ZERO32  # helloR.rnd and finishI.rnd: the deterministic mode
    psk_mode = 1
    t0 = PREFIX + b"handshake" + u8(1) + u8(1) + u8(psk_mode) + session_id + I["fp"] + R["fp"] + dtls_i + dtls_r
    ek_i = comp.kem_keygen(ek_seed_i)
    hello_i = b"\x01\x01\x01" + session_id + nonce_i + ek_i
    check(len(hello_i) == 1675, "HELLO_I length")
    ct_r, ss = comp.encaps_derand(ek_i, m_r, e_r)
    head_r = b"\x01\x02\x01" + nonce_r + ct_r
    check(len(head_r) == 1659, "HELLO_R head length")
    th1 = H(t0, hello_i, head_r)
    sig_r = comp.sign_derand(R["sk"], th1, PREFIX + b"hs-responder", rnd_r)
    th2 = H(t0, hello_i, head_r, sig_r)
    KS = lambda label, th, n: KDF(ss, psk, label, th, n)
    k_fin_r = KS("fin responder", th1, 64)
    fin_r = MAC(k_fin_r, th2)
    hello_r = head_r + sig_r + fin_r
    check(len(hello_r) == 6464, "HELLO_R length")
    th3 = H(t0, hello_i, hello_r)
    sig_i = comp.sign_derand(I["sk"], th3, PREFIX + b"hs-initiator", rnd_i)
    th4 = H(t0, hello_i, hello_r, b"\x01\x03\x01" + sig_i)
    k_fin_i = KS("fin initiator", th1, 64)
    fin_i = MAC(k_fin_i, th4)
    finish_i = b"\x01\x03\x01" + sig_i + fin_i
    check(len(finish_i) == 4808, "FINISH_I length")
    th5 = H(t0, hello_i, hello_r, finish_i)
    key_ir, key_ri = KS("data i2r", th5, 32), KS("data r2i", th5, 32)
    check(comp.verify(R["bundle"][2:], th1, sig_r, PREFIX + b"hs-responder"), "sig_R does not verify")
    check(comp.verify(I["bundle"][2:], th3, sig_i, PREFIX + b"hs-initiator"), "sig_I does not verify")
    check(comp.decaps(ek_seed_i, ct_r) == ss, "HELLO_R decapsulation differs")

    # --- records
    def record(key, direction, seq, inner_type, body):
        nonce = u8(direction) + b"\x00\x00\x00" + u64(seq)
        inner = u8(inner_type) + body
        header = b"\x01\x17"
        rec = header + AESGCM(key).encrypt(nonce, inner, header)
        return {"direction": direction, "seq": seq, "nonce": HX(nonce), "innerType": inner_type,
                "body": HX(body), "inner": HX(inner), "record": HX(rec)}

    rec_plan = {1: [7, 33, 200], 2: [11, 64, 129]}
    records = []
    rec_inputs = {}
    for direction, lens in rec_plan.items():
        key = key_ir if direction == 1 else key_ri
        for seq, n in enumerate(lens):
            body = S(f"record.{direction}.{seq}", n)
            rec_inputs[f"record.{direction}.{seq}"] = HX(body)
            records.append(record(key, direction, seq, 0x01, body))
    close_records = [record(key_ri, 2, 3, 0x02, b"\x00"), record(key_ir, 1, (1 << 24) - 1, 0x02, b"\x01")]

    inputs = {"pairSecret": pair_secret, "fpI": I["fp"], "fpR": R["fp"], "sessionId": session_id,
              "pskMode": psk_mode, "ekSeed_I": ek_seed_i, "nonce_I": nonce_i, "nonce_R": nonce_r,
              "helloR.m": m_r, "helloR.e": e_r, "helloR.rnd": rnd_r, "finishI.rnd": rnd_i,
              "probe.ping": probe_a, "probe.pong": probe_b}
    return {
        "roles": {"I": "identity A", "R": "identity B", "fpILessThanFpR": low_is_I},
        "inputs": {k: (v if isinstance(v, int) else HX(v)) for k, v in inputs.items()} | rec_inputs
        | {f"signal.{b['index']}.salt": b["salt"] for b in sig_blobs},
        "pairCtx": HX(ctx), "psk": HX(psk),
        "sdp": {"offer": sdp_offer, "answer": sdp_answer, "restartOffer": sdp_restart_offer,
                "restartAnswer": sdp_restart_answer},
        "dtlsFingerprints": {"I": {a: HX(d) for a, d in d_i.items()}, "R": {a: HX(d) for a, d in d_r.items()}},
        "dtlsI": HX(dtls_i), "dtlsR": HX(dtls_r),
        "signalling": sig_blobs,
        "t0": HX(t0), "ekI": HX(ek_i), "helloI": HX(hello_i), "ctR": HX(ct_r), "ss": HX(ss),
        "helloR": HX(hello_r), "finishI": HX(finish_i), "sigR": HX(sig_r), "sigI": HX(sig_i),
        "th1": HX(th1), "th2": HX(th2), "th3": HX(th3), "th4": HX(th4), "th5": HX(th5),
        "finKeyR": HX(k_fin_r), "finKeyI": HX(k_fin_i), "finR": HX(fin_r), "finI": HX(fin_i),
        "keyIR": HX(key_ir), "keyRI": HX(key_ri),
        "records": records, "closeRecords": close_records,
    }


# --- README ---------------------------------------------------------------------------------------------------------
ROW = ("| `protocol-v1.json` | layer C: byte-exact protocol vectors of the pairing (two SAS cases), presence and session "
       "flows from an independent implementation (`scripts/online/gen-protocol-vectors.py`) | "
       "protocol-vectors.test.ts, criteria 19 to 21 |")


def update_readme(readme, out_file, command, today, ossl_version, crypto_version):
    text = readme.read_text()
    sha = hashlib.sha256(out_file.read_bytes()).hexdigest()
    section = f"""## Independent implementation

No fixture of layers A and B was produced with the code under test. The expected values come from the files above.

`protocol-v1.json` (layer C) is different: no outside source exists for the labels, field order, transcripts and
key schedule of the protocol, so it is produced by an independent implementation, written from ADR 0006 alone.

| | |
|---|---|
| Source | `scripts/online/gen-protocol-vectors.py` (Python 3, `cryptography` {crypto_version}; ML-KEM-1024 and ML-DSA-87 from {ossl_version}; X448, Ed448, AES-GCM from pyca/cryptography; hashes and HMAC from `hashlib`; HKDF written by hand and checked against Wycheproof `hkdf_sha512`) |
| Command | `{command}` |
| Generated on | {today} |
| sha256 of `protocol-v1.json` | `{sha}` |
| Size | {out_file.stat().st_size} bytes |

The generator needs network on a cold cache: it downloads three pinned originals (Wycheproof `hkdf_sha512_test.json`
and the two composite draft vectors, URLs and sha256 as in the table above) for its self-checks. The output is the same
byte for byte on every run; the date above is the only part of this README that changes with a new run.
The tests of layer C take every expected value from this file and never from the code under test; the builder of the
module never edits the file or the generator (spec, criterion 22).
"""
    if "## Independent implementation" in text:
        text = text[:text.index("## Independent implementation")] + section
    else:
        text = text.rstrip("\n") + "\n\n" + section
    if "| `protocol-v1.json` |" not in text:
        text = re.sub(r"(\| `wycheproof-small\.json` \|[^\n]*\n)", lambda m: m[1] + ROW + "\n", text, count=1)
    readme.write_text(text)
    return sha


# --- main -----------------------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-dir", default=str(REPO / "web/src/online/crypto/vectors"))
    ap.add_argument("--cache-dir", default=str(Path(tempfile.gettempdir()) / "gen-protocol-vectors-cache"))
    ap.add_argument("--no-readme", action="store_true", help="do not touch README.md")
    args = ap.parse_args()
    exe = os.environ.get("OPENSSL") or shutil.which("openssl")
    if not exe:
        print("no openssl on PATH; run: nix shell nixpkgs#openssl_3_5 -c " + SCRIPT_REL, file=sys.stderr)
        return 2
    out_dir = Path(args.out_dir)
    with tempfile.TemporaryDirectory(prefix="gen-protocol-vectors-") as tmp:
        try:
            ossl = OpenSSL(exe, tmp)
        except (RuntimeError, subprocess.CalledProcessError) as e:
            print(f"{e}\nrun: nix shell nixpkgs#openssl_3_5 -c {SCRIPT_REL}", file=sys.stderr)
            return 2
        log(ossl.version)
        comp = Comp(ossl)
        try:
            selfcheck_hkdf(args.cache_dir)          # criterion 18: before any output
            selfcheck_adr_examples()
            selfcheck_composites(comp, args.cache_dir)

            A, B = make_identity(comp, "A"), make_identity(comp, "B")
            check(A["fp"] != B["fp"], "identities differ")
            app_url = "https://app.example.test/halma/"   # reserved .test domain; the origin is a placeholder
            base = 20793 * DAY_MS
            case1, secret1 = search_pairing(comp, A, B, 1, base + 10 * 3_600_000, app_url, ZERO32,
                                            lambda sa, sb, a, b: a < 100_000 and b >= 100_000,
                                            "a code with a leading zero")
            case1["note"] = "default case; sas_A has a leading zero (shown with six digits), sas_B has none"
            case2, _ = search_pairing(comp, A, B, 2, base + 11 * 3_600_000 + 23 * 60_000 + 45_678, app_url, ZERO32,
                                      lambda sa, sb, a, b: sa >= 1 << 53 and sb >= 1 << 53 and a != b,
                                      "both slices of the SAS MAC at least 2^53")
            case2["note"] = "both 8-byte slices of the SAS MAC are at least 2^53; a Number loses precision there"
            for c in (case1, case2):
                s = c["sas"]
                check(int(s["sliceA"]) % 1_000_000 == s["sasA"] and int(s["sliceB"]) % 1_000_000 == s["sasB"], "SAS")
            check(int(case2["sas"]["sliceA"]) >= 1 << 53 and int(case2["sas"]["sliceB"]) >= 1 << 53, "case 2 slices")

            presence = presence_section(A, B, secret1, A["inputs"]["installSecret"])
            session = session_section(comp, A, B, secret1)
        except SelfCheckError as e:
            print(f"SELF-CHECK FAILED: {e}", file=sys.stderr)
            return 1

        crypto_version = importlib.metadata.version("cryptography")
        doc = {
            "schema": "protocol-v1", "version": 1,
            "generator": {"script": SCRIPT_REL, "opensslVersion": ossl.version, "cryptographyVersion": crypto_version},
            "constants": {"PREFIX": PREFIX.decode(), "signatureLabel": SIG_LABEL.decode(),
                          "signaturePrefix": SIG_PREFIX.decode(), "kemLabel": KEM_LABEL.decode(),
                          "appUrl": app_url, "dayMillis": DAY_MS},
            "signatureRnd": HX(ZERO32),
            "identities": {"A": identity_json(A), "B": identity_json(B)},
            "pairing": [case1, case2],
            "presence": presence,
            "session": session,
        }
        out_dir.mkdir(parents=True, exist_ok=True)
        out = out_dir / "protocol-v1.json"
        tmp_out = out.with_name(out.name + ".tmp")
        tmp_out.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")
        os.replace(tmp_out, out)
        sha = hashlib.sha256(out.read_bytes()).hexdigest()
        log(f"wrote {out} ({out.stat().st_size} bytes, sha256 {sha})")
        if not args.no_readme and (out_dir / "README.md").exists():
            command = "nix shell nixpkgs#openssl_3_5 -c " + SCRIPT_REL
            update_readme(out_dir / "README.md", out, command, datetime.date.today().isoformat(), ossl.version,
                          crypto_version)
            log("README.md updated")
    return 0


if __name__ == "__main__":
    sys.exit(main())

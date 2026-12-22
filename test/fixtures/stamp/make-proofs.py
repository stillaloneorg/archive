"""Invented, deterministic proofs; regenerate with the pinned interpreter and -I.

These attestations and headers are test data, not claims about Bitcoin blocks.
Only info and an upgrade with an empty calendar whitelist are run: no network.
The separate manifest-2026-12-04.txt oracle is hand-written, not generated here.
"""

import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys

from opentimestamps.core.notary import BitcoinBlockHeaderAttestation, PendingAttestation
from opentimestamps.core.op import OpAppend, OpPrepend, OpSHA256
from opentimestamps.core.serialize import BytesSerializationContext
from opentimestamps.core.timestamp import DetachedTimestampFile, Timestamp


ROOT = Path(__file__).resolve().parents[3]
DEST = ROOT / "test/fixtures/stamp"
CALENDARS = [
    "https://alice.btc.calendar.opentimestamps.org",
    "https://bob.btc.calendar.opentimestamps.org",
]
SUBMITTED = 1764900000
CONFIRMED = 1765100000
NONCE = bytes.fromhex("000102030405060708090a0b0c0d0e0f")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_json(path, value):
    write(path, (json.dumps(value, indent=2) + "\n").encode())


def manifest(date, base, head):
    entries = []
    for line in (ROOT / "test/fixtures/SHA256SUMS").read_text().splitlines():
        digest, path = line.split("  ", 1)
        assert hashlib.sha256((ROOT / "test/fixtures" / path).read_bytes()).hexdigest() == digest
        entries.append((path.encode(), f"{digest} A {path}\n"))
    assert len(entries) == 7
    framing = (f"stillalone-manifest 1\nrepository stillaloneorg/archive-staging\n"
               f"date {date}\nbase {base}\nhead {head}\n")
    return (framing + "".join(line for _, line in sorted(entries))).encode()


def explorer(height, root):
    block_time = 1765000000 + height - 900001
    header = (struct.pack("<I", 0x20000000) + bytes.fromhex("42" * 32) + root
              + struct.pack("<III", block_time, 0x1D00FFFF, height))
    assert len(header) == 80
    block_hash = hashlib.sha256(hashlib.sha256(header).digest()).digest()[::-1].hex()
    write_json(DEST / f"explorer/{height}.json", {"hash": block_hash, "header": header.hex()})
    return block_time


def client(*args):
    result = subprocess.run(
        [sys.executable, "-I", ".ots/bin/ots", *args], cwd=ROOT,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False,
    )
    return result.returncode, result.stdout


def proof(path, data, heights):
    timestamp = Timestamp(hashlib.sha256(data).digest())
    trunk = timestamp.ops.add(OpAppend(NONCE)).ops.add(OpSHA256())
    branches = []
    for index, calendar in enumerate(CALENDARS):
        branch = trunk.ops.add(OpAppend(bytes([0xA0 + index]) * 16)).ops.add(OpSHA256())
        branch.attestations.add(PendingAttestation(calendar))
        branches.append(branch)
    times = {}
    for index, height in enumerate(heights):
        leaf = branches[index].ops.add(OpPrepend(bytes([0xB0 + index]) * 32))
        leaf = leaf.ops.add(OpSHA256()).ops.add(OpSHA256())
        leaf.attestations.add(BitcoinBlockHeaderAttestation(height))
        times[height] = explorer(height, leaf.msg)
    context = BytesSerializationContext()
    DetachedTimestampFile(OpSHA256(), timestamp).serialize(context)
    encoded = context.getbytes()
    write(path, encoded)
    code, info = client("--no-cache", "info", str(path.relative_to(ROOT)))
    assert code == 0, info
    assert f"File sha256 hash: {hashlib.sha256(data).hexdigest()}\n".encode() in info
    assert b"Timestamp:\n" in info
    for calendar in CALENDARS:
        assert f"verify PendingAttestation('{calendar}')".encode() in info
    for height in heights:
        assert f"verify BitcoinBlockHeaderAttestation({height})\n".encode() in info
    write(DEST / f"info/{hashlib.sha256(encoded).hexdigest()}.txt", info)
    return times


def main():
    for date, base, head, heights in [
        ("2026-12-05", "none", "1" * 40, [900001]),
        ("2026-12-06", "1" * 40, "2" * 40, []),
    ]:
        night = DEST / "proofs" / date
        data = manifest(date, base, head)
        write(night / "manifest.txt", data)
        times = proof(night / "manifest.txt.ots", data, heights)
        status = {
            "state": "confirmed" if heights else "pending",
            "manifest_sha256": hashlib.sha256(data).hexdigest(),
            "submitted_at": SUBMITTED,
            "calendars": CALENDARS,
        }
        if heights:
            status.update(height=900001, block_time=times[900001],
                          block_time_source="Blockstream Explorer", confirmed_at=CONFIRMED)
        write_json(night / "status.json", status)

    pending = DEST / "proofs/2026-12-06/manifest.txt"
    # Higher height is deliberately on the first branch in the printed tree.
    proof(DEST / "two-bitcoin.ots", pending.read_bytes(), [900003, 900002])
    code, output = client(
        "--no-cache", "--no-default-whitelist", "upgrade", "--dry-run",
        "test/fixtures/stamp/proofs/2026-12-06/manifest.txt.ots",
    )
    assert code == 1 and b"Failed! Timestamp not complete" in output, output
    write(DEST / "upgrade-pending.txt", output)
    write(DEST / "upgrade-pending.code", b"1\n")


if __name__ == "__main__":
    main()

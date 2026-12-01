"""Match ordinary AI Studio WAV downloads to recorded browser clicks."""

import argparse
from datetime import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
import wave


def capture_time(value):
    time = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if time.utcoffset() is None:
        raise ValueError("clickedAt must include its time zone")
    return time.timestamp()


def pcm_duration(path):
    try:
        with wave.open(str(path), "rb") as wav:
            frames = wav.getnframes()
            if frames < 1 or wav.getnchannels() != 1 or wav.getsampwidth() != 2:
                return None
            wav.setpos(frames - 1)
            if len(wav.readframes(1)) == 2:
                return frames / wav.getframerate()
    except (OSError, EOFError, wave.Error):
        return None
    return None


def collect(downloads, captures, out, pattern, save_delay):
    if not downloads.is_dir():
        raise ValueError("downloads must be an existing directory")
    if not isinstance(captures, list) or not captures:
        raise ValueError("captures must be a nonempty JSON array")

    ids = set()
    pending = []
    for entry in captures:
        capture_id = entry["id"]
        duration = entry["durationSec"]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", capture_id) or capture_id.casefold() in ids:
            raise ValueError(f"duplicate or invalid capture ID: {capture_id}")
        if not math.isfinite(duration) or duration < 0.1:
            raise ValueError(f"{capture_id}: incomplete player duration {duration}")
        filename = entry.get("filename")
        before = entry.get("previousFiles")
        if filename is not None and (not filename or Path(filename).name != filename):
            raise ValueError(f"{capture_id}: filename must be a single file name")
        if filename is None and (not isinstance(before, list) or not all(isinstance(name, str) for name in before)):
            raise ValueError(f"{capture_id}: provide filename or a pre-click previousFiles snapshot")
        ids.add(capture_id.casefold())
        pending.append((entry, capture_time(entry["clickedAt"])))

    candidates = []
    for file in downloads.glob(pattern):
        if not file.is_file() or not file.resolve().is_relative_to(downloads):
            continue
        stat = file.stat()
        installed_at = max(stat.st_ctime, stat.st_mtime)
        if any(-0.5 <= installed_at - clicked <= save_delay for _, clicked in pending):
            duration = pcm_duration(file)
            if duration is not None:
                candidates.append((file, installed_at, duration))

    files = []
    used = set()
    for entry, clicked in pending:
        wanted = entry["durationSec"]
        filename = entry.get("filename")
        previous = {name.casefold() for name in entry["previousFiles"]} if filename is None else set()
        matches = [(file, duration) for file, saved, duration in candidates
                   if -0.5 <= saved - clicked <= save_delay and abs(wanted - duration) <= 0.015
                   and (filename == file.name if filename is not None else file.name.casefold() not in previous)]
        capture_id = entry["id"]
        if len(matches) != 1:
            reason = "ambiguous" if matches else "missing"
            raise ValueError(f"{capture_id}: {reason} download ({len(matches)} matches)")
        source, duration = matches[0]
        resolved = source.resolve()
        if resolved in used:
            raise ValueError(f"{capture_id}: download was already matched to another capture")
        used.add(resolved)
        dest = out / f"{capture_id}.wav"
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if dest.is_symlink() or (dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() != digest):
            raise ValueError(f"{capture_id}: refusing to overwrite an existing take")
        result = dict(entry, file=dest.name, sourceName=source.name, durationSec=duration, sha256=digest)
        files.append((source, dest, result))

    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".collect-", dir=out) as temporary:
        stage = Path(temporary)
        for source, dest, result in files:
            if not dest.exists():
                shutil.copyfile(source, stage / dest.name)
                if hashlib.sha256((stage / dest.name).read_bytes()).hexdigest() != result["sha256"]:
                    raise ValueError(f"{result['id']}: downloaded bytes changed while copying")
        for _, dest, result in files:
            staged = stage / dest.name
            if staged.exists():
                os.link(staged, dest)
            if dest.is_symlink() or hashlib.sha256(dest.read_bytes()).hexdigest() != result["sha256"]:
                raise ValueError(f"{result['id']}: output WAV changed while collecting")
    return [result for _, _, result in files]


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--downloads", type=Path, required=True)
    cli.add_argument("--captures", type=Path, required=True, help="JSON download click records")
    cli.add_argument("--out", type=Path, required=True)
    cli.add_argument("--pattern", default="*.wav")
    cli.add_argument("--max-save-delay", type=float, default=4.0, help="Seconds after clicking")
    args = cli.parse_args()
    if "/" in args.pattern or "\\" in args.pattern or not math.isfinite(args.max_save_delay) or args.max_save_delay <= 0:
        cli.error("pattern must match a single directory and max-save-delay must be positive")
    try:
        captures = json.loads(args.captures.read_text(encoding="utf-8-sig"))
        results = collect(args.downloads.resolve(), captures, args.out.resolve(), args.pattern, args.max_save_delay)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        cli.exit(1, f"{error}\n")
    print(json.dumps(results, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()

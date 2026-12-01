"""Flag speech takes that drift from their voice's reference in pitch, brightness or level."""
import argparse
import json
import math
from pathlib import Path
import re
import subprocess
import sys

import librosa
import numpy as np
import soundfile as sf

SR, HOP = 16000, 160
LOUDNORM = "loudnorm=I=-19:TP=-2.5:LRA=7:print_format=json"


def integrated_lufs(pcm, rate):
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
         "-af", LOUDNORM, "-f", "null", "-"],
        input=np.ascontiguousarray(pcm, dtype="<f4").tobytes(), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=True,
    )
    return float(json.loads(re.findall(rb"\{[^{}]*\}", result.stderr)[-1])["input_i"])


def measure(root, entry):
    start = float(entry.get("start", 0))
    with sf.SoundFile(Path(root) / entry["file"]) as handle:
        rate = handle.samplerate
        handle.seek(int(start * rate))
        frames = int(float(entry["end"]) * rate) - int(start * rate) if entry.get("end") is not None else len(handle) - int(start * rate)
        pcm = handle.read(frames, dtype="float32")
    pcm = pcm.mean(1) if pcm.ndim > 1 else pcm
    y = librosa.resample(pcm, orig_sr=rate, target_sr=SR)
    voiced = librosa.feature.rms(y=y, frame_length=400, hop_length=HOP)[0]
    voiced = voiced > voiced.max() * 0.08
    if voiced.sum() < 5:
        raise ValueError(f"{entry['id']}: too little voiced audio")
    f0 = librosa.yin(y, fmin=60, fmax=400, sr=SR, frame_length=1024, hop_length=HOP)[voiced]
    power = np.abs(librosa.stft(y, n_fft=512, hop_length=HOP))[:, voiced] ** 2
    freqs = librosa.fft_frequencies(sr=SR, n_fft=512)
    return {
        "id": entry["id"], "voice": entry["voice"],
        "f0": float(np.median(f0[(f0 > 65) & (f0 < 320)])),
        "centroid": float((power * freqs[:, None]).sum() / power.sum()),
        "tilt": float(10 * np.log10(power[(freqs >= 1000) & (freqs < 4000)].sum() / power[(freqs > 80) & (freqs < 1000)].sum())),
        "lufs": integrated_lufs(pcm, rate),
    }


def judge(takes, pinned, tol):
    """Drift is judged against one reference take per voice: pinned, else the group median."""
    flagged = []
    for voice, group in takes.items():
        by_id = {take["id"]: take for take in group}
        ref = by_id[pinned[voice]] if voice in pinned else {key: float(np.median([take[key] for take in group])) for key in ("f0", "centroid", "tilt", "lufs")}
        for take in group:
            take["drift"] = [
                f"f0 {take['f0']:.0f}Hz vs {ref['f0']:.0f}Hz" if abs(math.log2(take["f0"] / ref["f0"])) > math.log2(1 + tol["f0"]) else None,
                f"centroid {take['centroid']:.0f}Hz vs {ref['centroid']:.0f}Hz" if abs(take["centroid"] / ref["centroid"] - 1) > tol["centroid"] else None,
                f"tilt {take['tilt']:.1f}dB vs {ref['tilt']:.1f}dB" if abs(take["tilt"] - ref["tilt"]) > tol["tilt"] else None,
                f"level {take['lufs']:.1f} vs {ref['lufs']:.1f} LUFS" if abs(take["lufs"] - ref["lufs"]) > tol["lufs"] else None,
            ]
            take["drift"] = [item for item in take["drift"] if item]
            if take["drift"]:
                flagged.append(take["id"])
    return flagged


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--segments", type=Path, required=True, help="Speech manifest: [{ id, file, start, end, voice }]")
    cli.add_argument("--root", type=Path, help="Directory the manifest's file paths are relative to (default: the manifest's)")
    cli.add_argument("--reference", action="append", default=[], metavar="VOICE=SHOT_ID", help="Pin the reference take of a voice")
    cli.add_argument("--f0", type=float, default=0.20, help="Allowed median pitch ratio (default 0.20)")
    cli.add_argument("--centroid", type=float, default=0.25, help="Allowed brightness ratio (default 0.25)")
    cli.add_argument("--tilt", type=float, default=3.0, help="Allowed high/low band tilt difference in dB (default 3.0)")
    cli.add_argument("--lufs", type=float, default=4.0, help="Allowed raw level difference in LU (default 4.0)")
    cli.add_argument("--json", type=Path, help="Write the full report here")
    args = cli.parse_args()

    entries = json.loads(args.segments.read_text(encoding="utf-8-sig"))
    root = args.root or args.segments.parent
    takes = {}
    for entry in entries:
        takes.setdefault(entry["voice"], []).append(measure(root, entry))
    pinned = dict(item.split("=", 1) for item in args.reference)
    for voice, shot_id in pinned.items():
        if shot_id not in [take["id"] for take in takes.get(voice, [])]:
            raise ValueError(f"Reference {voice}={shot_id} is not in the manifest")
    flagged = judge(takes, pinned, {"f0": args.f0, "centroid": args.centroid, "tilt": args.tilt, "lufs": args.lufs})

    for voice, group in takes.items():
        print(f"[{voice}] reference: {pinned.get(voice, 'group median')}")
        for take in group:
            mark = "  DRIFT " + "; ".join(take["drift"]) if take["drift"] else "  ok"
            print(f"  {take['id']:<12} f0 {take['f0']:>4.0f}Hz  centroid {take['centroid']:>5.0f}Hz  tilt {take['tilt']:>6.1f}dB  {take['lufs']:>6.1f} LUFS {mark}")
    print(f"{len(flagged)} of {sum(len(group) for group in takes.values())} takes drift from their voice reference.")
    if args.json:
        args.json.write_text(json.dumps({"takes": takes, "flagged": flagged}, indent=2) + "\n", encoding="utf-8")
    sys.exit(1 if flagged else 0)


if __name__ == "__main__":
    main()

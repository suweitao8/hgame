"""Render WebAsset storyboard stills with verified, shot-aligned speech."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit

import numpy as np
import soundfile as sf

RATE = 48000
FPS = 24
FRAME_SAMPLES = RATE // FPS
TARGET = -19.0
CEILING = -2.5
LEAD = 0.10
LINE_GAP = 0.14
TAIL = 0.16
SCENE_END_EXTRA = 0.45
MIN_SHOT_SEC = {"全景": 2.2, "远景": 2.2, "大远景": 2.2, "中景": 1.8, "近景": 1.4, "特写": 1.4}
DEFAULT_MIN_SHOT_SEC = 1.4


def ffmpeg(*args, **kwargs):
    return subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", *map(str, args)],
        check=True, **kwargs,
    )


def transcode_pcm(pcm, input_rate, *filters, output_rate=RATE):
    return np.frombuffer(ffmpeg(
        "-v", "error", "-f", "f32le", "-ar", input_rate, "-ac", 1,
        "-i", "pipe:0", *filters, "-ar", output_rate, "-f", "f32le", "pipe:1",
        input=np.asarray(pcm, dtype="<f4").tobytes(), stdout=subprocess.PIPE,
    ).stdout, dtype="<f4").copy()


def levels(pcm):
    result = ffmpeg(
        "-f", "f32le", "-ar", RATE, "-ac", 1, "-i", "pipe:0",
        "-af", "loudnorm=I=-19:TP=-2.5:LRA=7:print_format=json", "-f", "null", "NUL",
        input=np.asarray(pcm, dtype="<f4").tobytes(), stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    data = json.loads(re.findall(rb"\{[^{}]*\}", result.stderr)[-1])
    return float(data["input_i"]), float(data["input_tp"])


def level_clip(pcm):
    compressed = transcode_pcm(
        pcm, RATE, "-af",
        "acompressor=threshold=-22dB:ratio=2.2:attack=15:release=180:makeup=1",
    )
    if abs(len(compressed) - len(pcm)) > 2:
        raise ValueError("Compressor changed the shot duration")
    pcm = np.pad(compressed, (0, max(0, len(pcm) - len(compressed))))[:len(pcm)]
    loudness, true_peak = levels(pcm)
    if not math.isfinite(loudness) or not math.isfinite(true_peak):
        raise ValueError("Cannot level a blank take")
    gain = TARGET - loudness
    for _ in range(5):
        levelled = pcm * 10 ** (gain / 20)
        if true_peak + gain > CEILING:
            levelled = transcode_pcm(
                levelled, RATE, "-af",
                "aresample=192000,alimiter=limit=0.74989:attack=3:release=55:level=0:latency=1,aresample=48000",
            )
        if abs(len(levelled) - len(pcm)) > 2:
            raise ValueError("Limiter changed the shot duration")
        levelled = np.pad(levelled, (0, max(0, len(pcm) - len(levelled))))[:len(pcm)]
        actual, _ = levels(levelled)
        if abs(actual - TARGET) < 0.25:
            break
        gain += TARGET - actual
    return levelled


def speech_span(pcm, rate):
    if pcm.ndim != 1 or not pcm.size or not np.isfinite(pcm).all():
        raise ValueError("Expected nonempty, valid mono PCM")
    block = max(1, rate // 100)
    matrix = np.pad(pcm, (0, -len(pcm) % block)).reshape(-1, block)
    envelope = np.sqrt(np.mean(matrix ** 2, axis=1))
    active = np.flatnonzero(envelope >= max(0.0012, 0.015 * float(envelope.max())))
    if not len(active):
        raise ValueError("No voiced samples")
    start = max(0, (int(active[0]) - 9) * block)
    end = min(len(pcm), (int(active[-1]) + 12) * block)
    return pcm[start:end]


def retain_performance(pcm, rate):
    pcm = transcode_pcm(pcm, rate)
    fade = min(RATE // 140, len(pcm) // 2)
    ramp = np.linspace(0, 1, fade, dtype=np.float32)
    pcm[:fade] *= ramp
    pcm[-fade:] *= ramp[::-1]
    return pcm


def keyframe_path(project, shot):
    url = urlsplit(shot["keyframeUrl"])
    prefix = f"/files/drama/{project.name}/"
    if url.scheme or url.netloc or not url.path.startswith(prefix):
        raise ValueError(f"Invalid local storyboard image for {shot['id']}")
    image = (project / unquote(url.path.removeprefix(prefix))).resolve()
    if not image.is_relative_to(project) or not image.is_file():
        raise ValueError(f"Missing local storyboard image for {shot['id']}")
    return image


def render_storyboard(work, shots, tracks, images):
    public = work / "public"
    public.mkdir()
    inputs = []
    for index, (shot, track) in enumerate(zip(shots, tracks)):
        image = images[shot["id"]]
        filename = f"frame-{index}{image.suffix.lower()}"
        shutil.copyfile(image, public / filename)
        item = {
            "id": shot["id"], "frames": track["frames"], "image": filename,
            "camera": shot.get("camera"), "dialogue": re.sub(r"\s+", " ", shot["dialogue"]).strip(),
        }
        if track.get("cues"):
            item["cues"] = track["cues"]
        inputs.append(item)
    props = work / "storyboard.json"
    props.write_text(json.dumps({"shots": inputs}, ensure_ascii=False), encoding="utf-8")
    output = work / "storyboard.mp4"
    renderer = Path(__file__).resolve().parents[4] / "webasset/tools/drama-remotion/render.mjs"
    subprocess.run(["node", str(renderer), str(props), str(public), str(output), str(work / "bundle")], check=True)
    return output


def frame_ranges(items):
    ranges = []
    for item in items:
        start, end = item["startFrame"], item["startFrame"] + item["frames"]
        if ranges and start == ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], end)
        else:
            ranges.append((start, end))
    return ranges


def combine(work, name, items, video, total_frames, *, no_level=False):
    audio = np.concatenate([r["pcm"] for r in items])
    wav = work / f"{name}.wav"
    sf.write(wav,audio,RATE,subtype="PCM_24")
    partial = work / f"{name}.part.mp4"
    ranges = frame_ranges(items)
    if ranges == [(0, total_frames)]:
        video_options = ["-map", "0:v:0", "-c:v", "copy"]
    else:
        trims = [
            f"[0:v]trim=start_frame={start}:end_frame={end},setpts=PTS-STARTPTS[v{index}]"
            for index, (start, end) in enumerate(ranges)
        ]
        labels = "".join(f"[v{index}]" for index in range(len(ranges)))
        filters = ";".join([*trims, f"{labels}concat=n={len(ranges)}:v=1:a=0[v]"])
        video_options = ["-filter_complex", filters, "-map", "[v]", "-c:v", "libx264",
                         "-preset", "veryfast", "-crf", 19, "-pix_fmt", "yuv420p"]
    ffmpeg("-v", "error", "-y", "-i", video, "-i", wav, *video_options,
           "-map", "1:a:0", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", partial)
    target = work / f"{name}.mp4"
    ffmpeg("-v","error","-xerror","-i",partial,"-f","null","NUL")
    output = json.loads(subprocess.check_output([
        "ffprobe","-v","error","-show_entries",
        "stream=codec_name,width,height,nb_frames,duration,sample_rate,r_frame_rate","-of","json",str(partial),
    ],text=True))
    vid, sound = output["streams"]
    expected_frames = sum(r["frames"] for r in items)
    if (vid["codec_name"] != "h264" or vid["r_frame_rate"] != f"{FPS}/1"
            or (vid["width"], vid["height"]) != (1280, 720)
            or int(vid["nb_frames"]) != expected_frames):
        raise ValueError(f"{name}: unexpected frame count or video format")
    if sound["codec_name"] != "aac" or int(sound["sample_rate"]) != RATE:
        raise ValueError(f"{name}: unexpected audio format")
    duration = float(vid["duration"])
    if abs(duration - expected_frames / FPS) >= 0.002 or abs(float(sound["duration"]) - duration) >= 0.043:
        raise ValueError(f"{name}: audio and video durations disagree")
    result = ffmpeg("-v","error","-i",partial,"-vn","-f","f32le","pipe:1",stdout=subprocess.PIPE)
    decoded = np.frombuffer(result.stdout,dtype="<f4")
    # AAC 以 1024 采样为一帧，解码长度只会落在时间线前后一帧之内（实测会略短）；相差一帧以上才是音画错位
    if abs(len(decoded) - len(audio)) >= 1024:
        raise ValueError(f"{name}: decoded sample count disagrees with the storyboard")
    _, peak = levels(decoded) if any(r["voice"] for r in items) else (None, None)
    if peak is not None and (not math.isfinite(peak) or (not no_level and peak > -1.0)):
        raise ValueError(f"{name}: invalid audio peak {peak} dBTP")
    partial.replace(target)
    return {"file":target.name,"frames":expected_frames,"seconds":expected_frames/FPS,"truePeak":peak,"shots":[r["id"] for r in items]}


def decode_loudness(video, tracks, *, no_level=False):
    data = ffmpeg("-v", "error", "-xerror", "-i", video, "-vn", "-f", "f32le", "pipe:1", stdout=subprocess.PIPE)
    pcm = np.frombuffer(data.stdout, dtype="<f4")
    cursor = 0
    pieces = []
    for track in tracks:
        end = cursor + track["frames"] * FRAME_SAMPLES
        samples = pcm[cursor:end]
        spans = track.get("speechSpans") or ([(track["speechStart"], track["speechSamples"])] if track["voice"] else [])
        if spans:
            for span_start, span_samples in spans:
                start = cursor + span_start
                stop = min(len(pcm), start + span_samples)
                pieces.append((track, pcm[start:stop]))
        elif float(np.max(np.abs(samples))) > 0.015:
            raise ValueError(f"{track['id']}: expected a silent audio track")
        else:
            track.update(encodedLUFS=None, encodedTruePeak=None)
        cursor = end
    if abs(len(pcm) - cursor) >= 1024:
        raise ValueError("Encoded audio does not match the storyboard timeline")
    track_results = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for (track, _), (loudness, peak) in zip(pieces, pool.map(levels, (samples for _, samples in pieces))):
            if not no_level and (not -20 <= loudness <= -18 or peak > -1):
                raise ValueError(f"{track['id']}: decoded audio was {loudness} LUFS, {peak} dBTP")
            bucket = track_results.setdefault(track["id"], {"track": track, "lufs": [], "peaks": []})
            bucket["lufs"].append(loudness)
            bucket["peaks"].append(peak)
    for bucket in track_results.values():
        bucket["track"].update(
            encodedLUFS=round(sum(bucket["lufs"]) / len(bucket["lufs"]), 2),
            encodedTruePeak=max(bucket["peaks"]),
        )


def load_scope(project, chapter, scene_id):
    story = json.loads((project / "storyboards" / f"{chapter}.json").read_text(encoding="utf-8-sig"))
    shots = story["shots"]
    if not shots or len({shot["id"] for shot in shots}) != len(shots):
        raise ValueError("Storyboard has no shots or duplicate shot IDs")
    groups = {}
    for index, scene in enumerate(story["scenes"], 1):
        identifier = scene["id"]
        if identifier in groups or not re.fullmatch(r"[A-Za-z0-9_-]+", identifier):
            raise ValueError(f"Duplicate or invalid scene ID: {identifier}")
        groups[identifier] = (index, [shot["id"] for shot in shots if shot["sceneId"] == identifier])
    if scene_id:
        if scene_id not in groups:
            raise ValueError(f"Scene not found in chapter {chapter}: {scene_id}")
        shots = [shot for shot in shots if shot["sceneId"] == scene_id]
        groups = {scene_id: groups[scene_id]}
    if sum(len(group) for _, group in groups.values()) != len(shots) or any(not group for _, group in groups.values()):
        raise ValueError("Each selected shot must belong to one nonempty scene")
    return shots, groups


def shot_speech_lines(shot):
    raw = shot.get("lines")
    if isinstance(raw, list) and raw:
        cleaned = []
        for entry in raw:
            audio_type = (entry.get("audioType") or shot["audioType"]).strip()
            speaker = entry.get("speaker") if entry.get("speaker") is not None else shot.get("speaker")
            text = entry.get("dialogue") or ""
            if str(text).strip() or audio_type == "silent":
                cleaned.append({"audioType": audio_type, "speaker": speaker, "dialogue": text})
        if cleaned:
            return cleaned, True
    return [{"audioType": shot["audioType"], "speaker": shot.get("speaker"), "dialogue": shot["dialogue"]}], False


def resolve_line_voice(audio_type, speaker_raw, shot, meta, characters, by_id):
    if audio_type == "silent":
        return None, None
    speaker = (speaker_raw or "").strip()
    character = next((c for c in characters
                      if speaker and (c["name"] == speaker or speaker in (c.get("aliases") or []))), {})
    if not character and shot.get("characterIds"):
        first = shot["characterIds"][0]
        character = by_id.get(first if isinstance(first, str) else first.get("characterId"), {})
    profile = {"voiceId": meta.get("defaultNarratorVoice"), "voiceStyle": meta.get("narratorVoiceStyle")}
    if audio_type != "narration":
        profile = character
    expected_voice = (profile.get("voiceId") or "").strip() or None
    return expected_voice, profile.get("voiceStyle")


def prepare_audio(project, shots, segments, *, strict=False):
    edits = json.loads(segments.read_text(encoding="utf-8-sig")) if segments else []
    replacements = {entry["id"]: entry for entry in edits}
    if len(replacements) != len(edits):
        raise ValueError("Duplicate audio segment ID")
    meta = json.loads((project / "project.json").read_text(encoding="utf-8-sig"))
    characters = json.loads((project / "characters.json").read_text(encoding="utf-8-sig"))
    by_id = {character["id"]: character for character in characters}
    media_sources = {}
    spans = {}
    jobs = []
    shot_meta = {}
    for shot in shots:
        shot_id = shot["id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]+", shot_id):
            raise ValueError(f"Invalid storyboard shot ID: {shot_id}")
        lines, has_explicit_lines = shot_speech_lines(shot)
        shot_voice, _ = resolve_line_voice(shot["audioType"], shot.get("speaker"), shot, meta, characters, by_id)
        multi = len(lines) > 1
        line_infos = []
        for idx, line in enumerate(lines, 1):
            job_id = f"{shot_id}#{idx}" if multi else shot_id
            audio_type = line["audioType"]
            silent = audio_type == "silent"
            expected_voice, voice_style = resolve_line_voice(audio_type, line.get("speaker"), shot, meta, characters, by_id)
            line_infos.append((job_id, audio_type, line.get("speaker"), line["dialogue"], expected_voice))
            entry = replacements.get(job_id)
            job = {"id": job_id, "shotId": shot_id, "scene": shot["sceneId"], "speaker": line.get("speaker"),
                   "text": line["dialogue"], "voice": expected_voice, "style": voice_style if not silent else None,
                   "requiresSpeech": not silent}
            try:
                if silent:
                    if entry is not None:
                        raise ValueError("Silent shot must not have a speech segment")
                    job["ready"] = True
                    jobs.append(job)
                    continue
                if not expected_voice:
                    raise ValueError("No voice assigned")
                if entry is None:
                    raise ValueError("No audio segment")
                if entry["voice"] != expected_voice or entry["expected"] != line["dialogue"]:
                    raise ValueError("Voice or script differs from the storyboard")
                name = entry["file"]
                file = (segments.parent / name).resolve()
                if Path(name).is_absolute() or not file.is_relative_to(segments.parent) or file.suffix.lower() != ".wav":
                    raise ValueError("WAV must be relative to the segment manifest")
                if name not in media_sources:
                    media_sources[name] = sf.read(file, dtype="float32")
                pcm, rate = media_sources[name]
                if not 0 <= entry["start"] < entry["end"] <= len(pcm) / rate + 0.001:
                    raise ValueError("Segment outside the audio file")
                start = round(entry["start"] * rate)
                end = round(entry["end"] * rate)
                spans[job_id] = (speech_span(pcm[start:end], rate), rate)
                job["ready"] = True
            except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
                if strict:
                    raise ValueError(f"{job_id}: {error}") from error
                job.update(ready=False, reason=str(error))
            jobs.append(job)
        shot_meta[shot_id] = {
            "shotVoice": shot_voice,
            "hasExplicitLines": has_explicit_lines,
            "lines": line_infos,
        }
    return jobs, replacements, spans, shot_meta


def render(project, chapter, scene_id, segments, export, work, *, no_level=False):
    shots, groups = load_scope(project, chapter, scene_id)
    jobs, replacements, spans, shot_meta = prepare_audio(project, shots, segments, strict=True)
    if not scene_id and set(replacements) != {job["id"] for job in jobs if job["requiresSpeech"]}:
        raise ValueError("Expected exactly one audio segment per storyboard speech line")
    images = {shot["id"]: keyframe_path(project, shot) for shot in shots}
    def source_image(shot_id):
        image = images[shot_id].stat()
        return [image.st_size, image.st_mtime_ns // 1_000_000]

    def source_row(shot):
        meta_info = shot_meta[shot["id"]]
        row = [
            shot["id"], shot["sceneId"], shot.get("camera"), shot.get("shotType"), shot["audioType"], shot.get("speaker"),
            shot["dialogue"], meta_info["shotVoice"], shot["keyframeUrl"], source_image(shot["id"]),
        ]
        if meta_info["hasExplicitLines"]:
            row.append([
                [audio_type, (speaker or None), text, voice]
                for _, audio_type, speaker, text, voice in meta_info["lines"]
            ])
        if shot["audioType"] == "silent":
            row.append(shot["durationSec"])
        return row

    source = {"scenes": list(groups), "shots": [source_row(shot) for shot in shots]}
    scene_ends = {group[-1] for _, group in groups.values()}

    def compose(shot):
        shot_id = shot["id"]
        line_infos = shot_meta[shot_id]["lines"]
        spoken_takes = []
        for job_id, audio_type, _, text, voice in line_infos:
            entry = replacements.get(job_id)
            if audio_type != "silent" and entry:
                performance = retain_performance(*spans[job_id])
                if not no_level:
                    performance = level_clip(performance)
                spoken_takes.append((job_id, performance, re.sub(r"\s+", " ", text).strip(), voice, entry["file"]))
        if spoken_takes:
            lead = round(LEAD * RATE)
            gap = round(LINE_GAP * RATE)
            tail = TAIL + (SCENE_END_EXTRA if shot_id in scene_ends else 0)
            cursor = lead
            placed = []
            for idx, (job_id, performance, text, voice, file) in enumerate(spoken_takes):
                if idx > 0:
                    cursor += gap
                placed.append((job_id, cursor, performance, text, voice, file))
                cursor += len(performance)
            total_needed = cursor + round(tail * RATE)
            frames = math.ceil(max(total_needed, MIN_SHOT_SEC.get(shot.get("shotType"), DEFAULT_MIN_SHOT_SEC) * RATE) / FRAME_SAMPLES)
            pcm = np.zeros(frames * FRAME_SAMPLES, dtype=np.float32)
            speech_spans = []
            cues = []
            for idx, (_, start_sample, performance, text, _, _) in enumerate(placed):
                pcm[start_sample:start_sample + len(performance)] = performance
                speech_spans.append((start_sample, len(performance)))
                from_frame = round(start_sample / FRAME_SAMPLES)
                to_frame = round(placed[idx + 1][1] / FRAME_SAMPLES) if idx + 1 < len(placed) else frames
                if to_frame <= from_frame:
                    to_frame = min(frames, from_frame + 1)
                if text:
                    cues.append({"from": from_frame, "to": to_frame, "text": text})
            return {
                "id": shot_id, "frames": frames, "pcm": pcm,
                "speechStart": speech_spans[0][0], "speechSamples": speech_spans[0][1],
                "speechSpans": speech_spans, "cues": cues,
                "voice": placed[0][4], "audioSource": placed[0][5] if len(placed) == 1 else [p[5] for p in placed],
            }
        frames = math.ceil(max(1.0, float(shot["durationSec"])) * FPS)
        pcm = np.zeros(frames * FRAME_SAMPLES, dtype=np.float32)
        return {"id": shot_id, "frames": frames, "pcm": pcm,
                "speechStart": 0, "speechSamples": 0, "speechSpans": [], "cues": [],
                "voice": None, "audioSource": None}

    with ThreadPoolExecutor(max_workers=4) as pool:
        tracks = list(pool.map(compose, shots))
    total_frames = 0
    for track in tracks:
        track["startFrame"] = total_frames
        total_frames += track["frames"]
    video = render_storyboard(work, shots, tracks, images)
    track_map = {track["id"]: track for track in tracks}
    scene_outputs = {
        scene_id: combine(work, f"scene-{index:02d}", [track_map[shot_id] for shot_id in group], video, total_frames, no_level=no_level)
        for scene_id, (index, group) in groups.items()
    }
    chapter_output = None if scene_id else combine(work, f"chapter-{chapter}-full", tracks, video, total_frames, no_level=no_level)
    main_output = chapter_output or scene_outputs[scene_id]
    decode_loudness(work / main_output["file"], tracks, no_level=no_level)

    if any(row[9] != source_image(row[0]) for row in source["shots"]):
        raise ValueError("Storyboard image changed while rendering")
    evidence = {"renderer": "remotion", "source": source, "scenes": scene_outputs, "chapter": chapter_output, "tracks": [
        {key: value for key, value in track.items() if key not in ("pcm", "startFrame", "speechStart", "speechSamples", "speechSpans", "cues")}
        for track in tracks
    ]}
    (export / "mix-evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    files = [*scene_outputs.values(), chapter_output] if chapter_output else scene_outputs.values()
    for entry in files:
        (work / entry["file"]).rename(export / entry["file"])
    duration_field = "sceneSeconds" if scene_id else "chapterSeconds"
    measured = [track["encodedLUFS"] for track in tracks if track["voice"]]
    return {"shots": len(tracks), "scenes": len(groups), duration_field: main_output["seconds"],
            "encodedLUFS": [min(measured), max(measured)] if measured else None}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--project", type=Path, required=True)
    cli.add_argument("--chapter", type=int, required=True)
    cli.add_argument("--scene", help="Render one storyboard scene ID")
    cli.add_argument("--segments", type=Path, help="Verified speech segments, optional when planning")
    cli.add_argument("--plan", action="store_true", help="List voice jobs and reusable segments without rendering")
    cli.add_argument("--no-level", action="store_true", help="Skip per-shot loudness leveling to inspect raw TTS levels")
    cli.add_argument("--out", type=Path)
    args = cli.parse_args()
    project = args.project.resolve()
    if args.chapter < 1:
        cli.error("Choose a positive chapter number")
    chapter = f"{args.chapter:03d}"
    try:
        segments = args.segments.resolve() if args.segments else None
        if args.plan:
            shots, _ = load_scope(project, chapter, args.scene)
            jobs, _, _, _ = prepare_audio(project, shots, segments)
            print(json.dumps({"jobs": jobs}, ensure_ascii=False))
            return
        if not (args.out and segments):
            cli.error("Rendering requires --segments and --out")
        out = args.out.resolve()
        if out.is_relative_to(project) or out.exists() or args.out.is_symlink():
            cli.error("Choose a new output directory outside the drama project")
        out.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(prefix=".render-", dir=out.parent) as temporary:
            work = Path(temporary) / "work"
            export = Path(temporary) / "export"
            work.mkdir()
            export.mkdir()
            result = render(project, chapter, args.scene, segments, export, work, no_level=args.no_level)
            if out.exists():
                raise ValueError("Output already exists")
            export.rename(out)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        cli.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()

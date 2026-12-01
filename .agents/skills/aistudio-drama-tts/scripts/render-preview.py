"""Render WebAsset storyboard stills with verified, shot-aligned speech."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import re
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
ASS_HEADER = '[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Microsoft YaHei,40,&H00FFFFFF,&H00FFFFFF,&H00101822,&H70000000,0,0,0,0,100,100,0,0,1,2.6,1.4,2,64,64,48,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'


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


def timestamp(seconds):
    minutes, centiseconds = divmod(round(100 * seconds), 6000)
    second, subsecond = divmod(centiseconds, 100)
    return f"0:{minutes:02}:{second:02}.{subsecond:02}"


def keyframe_path(project, shot):
    url = urlsplit(shot["keyframeUrl"])
    prefix = f"/files/drama/{project.name}/"
    if url.scheme or url.netloc or not url.path.startswith(prefix):
        raise ValueError(f"Invalid local storyboard image for {shot['id']}")
    image = (project / unquote(url.path.removeprefix(prefix))).resolve()
    if not image.is_relative_to(project) or not image.is_file():
        raise ValueError(f"Missing local storyboard image for {shot['id']}")
    return image


def rebuild_shot(shot, frames, ass_header, image, work):
    shot_id = shot["id"]
    subtitle = re.sub(r"\s+", " ", shot["dialogue"]).strip()
    subtitle = subtitle.replace("\\", "＼").replace("{", "｛").replace("}", "｝")
    ass = work / f"{shot_id}.ass"
    ass.write_text(ass_header + f"Dialogue: 0,0:00:00.10,{timestamp(frames/FPS)},Default,,0,0,0,,{subtitle}\n",
                   encoding="utf-8")
    step = f"(on/{max(frames - 1, 1)})"
    progress = f"({step}*{step}*(3-2*{step}))"
    camera = shot.get("camera")
    zoom, horizontal = "1", "0.5"
    if camera == "缓推":
        zoom = f"1+0.055*{progress}"
    elif camera == "缓拉":
        zoom = f"1.055-0.055*{progress}"
    elif camera in ("横移","跟拍","环绕"):
        zoom, horizontal = "1.045", f"0.28+0.44*{progress}"
    base = (
        "scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720,setsar=1,"
        f"loop=loop=-1:size=1:start=0,setpts=N/({FPS}*TB)"
    )
    motion = ""
    if zoom != "1":
        # Sample fractional crop coordinates instead of jumping between integer zoompan windows.
        width, height = f"(W/({zoom}))", f"(H/({zoom}))"
        left, top = f"((W-{width})*({horizontal}))", f"((H-{height})*0.52)"
        right, bottom = f"({left}+{width})", f"({top}+{height})"
        motion = (
            ",format=yuv444p,perspective=sense=source:eval=frame:interpolation=cubic"
            f":x0={left}:y0={top}:x1={right}:y1={top}:x2={left}:y2={bottom}:x3={right}:y3={bottom}"
        )
    video = work / f"{shot_id}.mp4"
    ffmpeg("-v","error","-y","-filter_threads",1,"-framerate",FPS,"-i",image,
           "-vf",f"{base}{motion},ass={ass.name},format=yuv420p,setsar=1",
           "-frames:v",frames,"-an","-c:v","libx264","-preset","veryfast","-crf",19,
           "-g",48,"-bf",0,"-threads",2,"-video_track_timescale",24000,video,cwd=work)
    return video


def combine(work, name, items):
    manifest = work / f"{name}.ffconcat"
    manifest.write_text("ffconcat version 1.0\n" + "".join(
        f"file shots/{r['video'].name}\nduration {r['frames'] / FPS:.9f}\n" for r in items
    ), encoding="utf-8")
    audio = np.concatenate([r["pcm"] for r in items])
    wav = work / f"{name}.wav"
    sf.write(wav,audio,RATE,subtype="PCM_24")
    partial = work / f"{name}.part.mp4"
    ffmpeg("-v","error","-y","-f","concat","-safe",1,"-i",manifest,"-i",wav,
           "-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-b:a","160k",
           "-movflags","+faststart",partial)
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
    if not len(audio) <= len(decoded) < len(audio) + 1024:
        raise ValueError(f"{name}: decoded sample count disagrees with the storyboard")
    _, peak = levels(decoded) if any(r["voice"] for r in items) else (None, None)
    if peak is not None and (not math.isfinite(peak) or peak > -1.0):
        raise ValueError(f"{name}: invalid audio peak {peak} dBTP")
    partial.replace(target)
    return {"file":target.name,"frames":expected_frames,"seconds":expected_frames/FPS,"truePeak":peak,"shots":[r["id"] for r in items]}


def decode_loudness(video, tracks):
    data = ffmpeg("-v", "error", "-xerror", "-i", video, "-vn", "-f", "f32le", "pipe:1", stdout=subprocess.PIPE)
    pcm = np.frombuffer(data.stdout, dtype="<f4")
    cursor = 0
    pieces = []
    for track in tracks:
        end = cursor + track["frames"] * FRAME_SAMPLES
        samples = pcm[cursor:end]
        if track["voice"]:
            pieces.append((track, samples))
        elif float(np.max(np.abs(samples))) > 0.015:
            raise ValueError(f"{track['id']}: expected a silent audio track")
        else:
            track.update(encodedLUFS=None, encodedTruePeak=None)
        cursor = end
    if not cursor <= len(pcm) < cursor + 1024:
        raise ValueError("Encoded audio does not match the storyboard timeline")
    with ThreadPoolExecutor(max_workers=4) as pool:
        for (track, _), (loudness, peak) in zip(pieces, pool.map(levels, (samples for _, samples in pieces))):
            if not -20 <= loudness <= -18 or peak > -1:
                raise ValueError(f"{track['id']}: decoded audio was {loudness} LUFS, {peak} dBTP")
            track.update(encodedLUFS=loudness, encodedTruePeak=peak)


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
    for shot in shots:
        shot_id = shot["id"]
        entry = replacements.get(shot_id)
        speaker = (shot.get("speaker") or "").strip()
        character = next((character for character in characters
                          if speaker and (character["name"] == speaker or speaker in (character.get("aliases") or []))), {})
        if not character and shot.get("characterIds"):
            first = shot["characterIds"][0]
            character = by_id.get(first if isinstance(first, str) else first.get("characterId"), {})
        silent = shot["audioType"] == "silent"
        profile = {"voiceId": meta.get("defaultNarratorVoice"), "voiceStyle": meta.get("narratorVoiceStyle")}
        if shot["audioType"] != "narration":
            profile = character
        expected_voice = (profile.get("voiceId") or "").strip() or None
        if silent:
            expected_voice = None
        job = {"id": shot_id, "scene": shot["sceneId"], "speaker": shot.get("speaker"),
               "text": shot["dialogue"], "voice": expected_voice, "style": profile.get("voiceStyle") if not silent else None,
               "requiresSpeech": not silent}
        if not re.fullmatch(r"[A-Za-z0-9_-]+", shot_id):
            raise ValueError(f"Invalid storyboard shot ID: {shot_id}")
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
            if entry["voice"] != expected_voice or entry["expected"] != shot["dialogue"]:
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
            spans[shot_id] = (speech_span(pcm[start:end], rate), rate)
            job["ready"] = True
        except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
            if strict:
                raise ValueError(f"{shot_id}: {error}") from error
            job.update(ready=False, reason=str(error))
        jobs.append(job)
    return jobs, replacements, spans


def render(project, chapter, scene_id, segments, export, work):
    shots, groups = load_scope(project, chapter, scene_id)
    jobs, replacements, spans = prepare_audio(project, shots, segments, strict=True)
    if not scene_id and set(replacements) != {job["id"] for job in jobs if job["requiresSpeech"]}:
        raise ValueError("Expected exactly one audio segment per storyboard shot")
    images = {shot["id"]: keyframe_path(project, shot) for shot in shots}
    def source_image(shot_id):
        image = images[shot_id].stat()
        return [image.st_size, image.st_mtime_ns // 1_000_000]

    source = {"scenes": list(groups), "shots": [
        [shot["id"], shot["sceneId"], shot.get("camera"), shot["audioType"], shot.get("speaker"),
         shot["dialogue"], job["voice"], shot["keyframeUrl"], source_image(shot["id"])]
        + ([shot["durationSec"]] if not job["requiresSpeech"] else [])
        for shot, job in zip(shots, jobs)
    ]}
    scene_ends = {group[-1] for _, group in groups.values()}
    shot_dir = work / "shots"
    shot_dir.mkdir()

    def compose(shot):
        shot_id = shot["id"]
        entry = replacements.get(shot_id)
        if entry:
            performance = retain_performance(*spans[shot_id])
            lead = round(0.16 * RATE)
            tail = 0.50 if shot_id in scene_ends else 0.36
            minimum = lead + len(performance) + round(tail * RATE)
            frames = math.ceil(max(minimum, 1.65 * RATE) / FRAME_SAMPLES)
            pcm = np.pad(performance, (lead, frames * FRAME_SAMPLES - lead - len(performance)))
            pcm = level_clip(pcm)
        else:
            frames = math.ceil(max(1.0, float(shot["durationSec"])) * FPS)
            pcm = np.zeros(frames * FRAME_SAMPLES, dtype=np.float32)
        video = rebuild_shot(shot, frames, ASS_HEADER, images[shot_id], shot_dir)
        return {"id": shot_id, "frames": frames, "video": video, "pcm": pcm,
                "voice": entry["voice"] if entry else None, "audioSource": entry["file"] if entry else None}

    with ThreadPoolExecutor(max_workers=4) as pool:
        tracks = list(pool.map(compose, shots))
    track_map = {track["id"]: track for track in tracks}
    scene_outputs = {
        scene_id: combine(work, f"scene-{index:02d}", [track_map[shot_id] for shot_id in group])
        for scene_id, (index, group) in groups.items()
    }
    chapter_output = None if scene_id else combine(work, f"chapter-{chapter}-full", tracks)
    main_output = chapter_output or scene_outputs[scene_id]
    decode_loudness(work / main_output["file"], tracks)

    if any(row[8] != source_image(row[0]) for row in source["shots"]):
        raise ValueError("Storyboard image changed while rendering")
    evidence = {"source": source, "scenes": scene_outputs, "chapter": chapter_output, "tracks": [
        {key: value for key, value in track.items() if key not in ("pcm", "video")} for track in tracks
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
            jobs, _, _ = prepare_audio(project, shots, segments)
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
            result = render(project, chapter, args.scene, segments, export, work)
            if out.exists():
                raise ValueError("Output already exists")
            export.rename(out)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        cli.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()

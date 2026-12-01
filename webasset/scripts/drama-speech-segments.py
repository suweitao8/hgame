"""漫剧成片的字幕分段识别（FunASR：FSMN-VAD 按停顿切人声段落，SenseVoiceSmall 逐段转写）。

只做识别、不改成片。这里的转写只用来给剧本原文定时间（Node 侧 webasset/lib/drama-subtitles.mjs
按各段识别出的字数把剧本原文的句子对到人声段落上），同音字识别误差不影响字幕文字。

用法：python drama-speech-segments.py <job.json>
job.json：{"files": [{"id", "path"}]}
stdout 最后一行以 __RESULT__ 开头，后接 JSON：
  {"ok": true, "device", "results": [{id, duration, width, height, speechStart, speechEnd,
   segments: [{start, end, text, chars}]}]}
时间单位为秒，相对传入的音频文件本身。
"""
import json
import re
import subprocess
import sys

# VAD 在多长的停顿处切段（毫秒）。默认值偏大，整句旁白常被切成一段，字幕只能按字数均分；
# 调小后逗号处的停顿也会切开，字幕时间更贴着实际说话。
VAD_MAX_END_SILENCE_MS = 300
# 短于这个时长的段落不识别也显示不了（多为杂音）
MIN_SEGMENT_SEC = 0.08


def load_wav_16k(path):
    raw = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'],
        check=True, capture_output=True,
    ).stdout
    import numpy as np
    return np.frombuffer(raw, dtype=np.float32).copy()


def probe_size(path):
    # 画面尺寸：字幕每行能放几个字、字号多大都按它算
    out = subprocess.run(
        ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path],
        check=True, capture_output=True, text=True,
    ).stdout.strip().split(',')
    return int(out[0]), int(out[1])


def normalize(text):
    # 去掉识别器输出的 <|zh|><|NEUTRAL|> 这类标签，再只留汉字/字母/数字
    text = re.sub(r'<\|[^|]*\|>', '', text or '')
    return re.sub(r'[^\u4e00-\u9fffA-Za-z0-9]', '', text)


def main():
    job = json.load(open(sys.argv[1], encoding='utf-8'))
    import torch
    from funasr import AutoModel

    device = 'cuda:0' if torch.cuda.is_available() else 'cpu'
    vad = AutoModel(model='fsmn-vad', device=device, disable_update=True, disable_log=True, disable_pbar=True)
    asr = AutoModel(model='iic/SenseVoiceSmall', device=device, disable_update=True, disable_log=True, disable_pbar=True)

    results = []
    for index, item in enumerate(job['files'], 1):
        print(f'[{index}/{len(job["files"])}] {item["id"]}', file=sys.stderr, flush=True)
        wav = load_wav_16k(item['path'])
        duration = len(wav) / 16000
        width, height = probe_size(item['path'])
        entry = {'id': item['id'], 'duration': round(duration, 3), 'width': width, 'height': height,
                 'speechStart': None, 'speechEnd': None, 'segments': []}
        speech = vad.generate(input=wav, max_end_silence_time=VAD_MAX_END_SILENCE_MS, batch_size_s=300)[0]['value'] or []
        for start_ms, end_ms in speech:
            start, end = start_ms / 1000, end_ms / 1000
            if end - start < MIN_SEGMENT_SEC:
                continue
            clip = wav[int(start_ms * 16):int(end_ms * 16)]
            text = normalize(asr.generate(input=clip, cache={}, language='zh', use_itn=False, ban_emo_unk=True, batch_size_s=60)[0]['text'])
            entry['segments'].append({'start': round(start, 3), 'end': round(end, 3), 'text': text, 'chars': len(text)})
        if entry['segments']:
            entry['speechStart'] = entry['segments'][0]['start']
            entry['speechEnd'] = entry['segments'][-1]['end']
        results.append(entry)

    print('__RESULT__' + json.dumps({'ok': True, 'device': device, 'results': results}, ensure_ascii=False))


if __name__ == '__main__':
    main()

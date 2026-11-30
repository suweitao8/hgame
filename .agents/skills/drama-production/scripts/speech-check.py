"""漫剧成片人声检测 + 转写核对（FunASR：FSMN-VAD 定首尾，SenseVoiceSmall 转写）。

用法：python speech-check.py <job.json>
job.json：{"files": [{"id", "path", "text", "type": "narration|dialogue|telepathy|silent"}]}
stdout 最后一行以 __RESULT__ 开头，后接 JSON：
  {"ok": true, "device", "results": [{id, duration, speechStart, speechEnd, speechSec,
   headSilence, tailSilence, segments, transcript, expected, cer, ratio, status}]}
status：pass = 与剧本对上（允许同音字识别误差）；review = 有 1 字级差异需人工听；fail = 漏说 / 重复 / 多说 / 缺声。
substitutions 多为识别器同音误差；deletions = 剧本有却没听到；insertions = 剧本没有却听到（重复、多说）。
"""
import json
import re
import subprocess
import sys


def load_wav_16k(path):
    raw = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'],
        check=True, capture_output=True,
    ).stdout
    import numpy as np
    return np.frombuffer(raw, dtype=np.float32).copy()


def normalize(text):
    # 去掉识别器输出的 <|zh|><|NEUTRAL|><|BGM|> 这类标签，再只留汉字/字母/数字
    text = re.sub(r'<\|[^|]*\|>', '', text or '')
    return re.sub(r'[^\u4e00-\u9fffA-Za-z0-9]', '', text)


def align(ref, hyp):
    """编辑距离回溯，返回 (substitutions, deletions, insertions)。
    deletions = 剧本有而没听到的字（漏说）；insertions = 剧本没有却听到的字（重复 / 多说）。"""
    n, m = len(ref), len(hyp)
    dist = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dist[i][0] = i
    for j in range(m + 1):
        dist[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            dist[i][j] = min(dist[i - 1][j] + 1, dist[i][j - 1] + 1, dist[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]))
    subs = dels = ins = 0
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and dist[i][j] == dist[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            subs += ref[i - 1] != hyp[j - 1]
            i, j = i - 1, j - 1
        elif i > 0 and dist[i][j] == dist[i - 1][j] + 1:
            dels += 1
            i -= 1
        else:
            ins += 1
            j -= 1
    return subs, dels, ins


def find_repeat(hyp, min_len=2):
    """找紧挨着说了两遍的片段（如「一整车七个人一整车七个人」），返回最长的一段。"""
    best = ''
    for size in range(min_len, len(hyp) // 2 + 1):
        for start in range(0, len(hyp) - 2 * size + 1):
            if hyp[start:start + size] == hyp[start + size:start + 2 * size]:
                if size > len(best):
                    best = hyp[start:start + size]
    return best


def classify(entry):
    """同音字识别误差很常见（如「飞剑」听成「飞溅」），只按字数判会误伤；
    真正的缺陷是漏说（deletions）和重复/多说（insertions）。"""
    ref, hyp = entry['expected'], entry['transcript']
    if not hyp:
        return 'fail'
    n = max(1, len(ref))
    extra = entry['insertions'] + entry['deletions']
    sub_rate = entry['substitutions'] / n
    ratio = len(hyp) / n
    if extra <= 1 and sub_rate <= 0.34 and 0.8 <= ratio <= 1.2:
        return 'pass'
    if extra >= 2 or sub_rate > 0.5 or ratio < 0.7 or ratio > 1.3:
        # 极短台词（<= 4 字，多为语气词 / 呻吟）识别器本身就不可靠，交给人工听
        return 'review' if len(ref) <= 4 else 'fail'
    return 'review'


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
        speech_type = item.get('type') or 'silent'
        entry = {
            'id': item['id'], 'duration': round(duration, 3), 'type': speech_type,
            'speechStart': None, 'speechEnd': None, 'speechSec': 0, 'headSilence': None, 'tailSilence': None,
            'segments': [], 'transcript': '', 'expected': normalize(item.get('text')),
            'cer': None, 'ratio': None, 'substitutions': 0, 'deletions': 0, 'insertions': 0, 'repeat': '',
            'status': 'skip',
        }
        if speech_type == 'silent':
            results.append(entry)
            continue

        segments = vad.generate(input=wav, batch_size_s=300)[0]['value'] or []
        entry['segments'] = [[round(s / 1000, 3), round(e / 1000, 3)] for s, e in segments]
        if segments:
            start_ms, end_ms = segments[0][0], segments[-1][1]
            speech = wav[int(start_ms * 16):int(end_ms * 16)]
            text = asr.generate(input=speech, cache={}, language='zh', use_itn=False, ban_emo_unk=True, batch_size_s=60)[0]['text']
            entry['transcript'] = normalize(text)
            entry['speechStart'] = round(start_ms / 1000, 3)
            entry['speechEnd'] = round(end_ms / 1000, 3)
            entry['speechSec'] = round((end_ms - start_ms) / 1000, 3)
            entry['headSilence'] = entry['speechStart']
            entry['tailSilence'] = round(duration - entry['speechEnd'], 3)

        ref = entry['expected']
        hyp = entry['transcript']
        subs, dels, ins = align(ref, hyp)
        entry['substitutions'], entry['deletions'], entry['insertions'] = subs, dels, ins
        entry['repeat'] = find_repeat(hyp) if len(ref) >= 4 else ''
        entry['cer'] = round((subs + dels + ins) / len(ref), 3) if ref else None
        entry['ratio'] = round(len(hyp) / len(ref), 3) if ref else None
        entry['status'] = classify(entry)
        results.append(entry)

    print('__RESULT__' + json.dumps({'ok': True, 'device': device, 'results': results}, ensure_ascii=False))


if __name__ == '__main__':
    main()

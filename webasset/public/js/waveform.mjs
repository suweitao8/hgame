let decoder;
export function decodePreview(bytes) {
  // Inspect PCM before the first playback gesture, without starting an audio device.
  decoder ??= new OfflineAudioContext(2, 1, 48000);
  return decoder.decodeAudioData(bytes);
}

export function waveformPeaks(samples, width) {
  const peaks = new Float32Array(width * 2);
  const step = samples.length / width;
  for (let i = 0; i < width; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(samples.length, Math.max(start+1, Math.floor((i+1)*step)));
    let lo = 0, hi = 0;
    for (let j = start; j < end; j++) {
      lo = Math.min(lo, samples[j]);
      hi = Math.max(hi, samples[j]);
    }
    peaks[i*2] = lo;
    peaks[i*2+1] = hi;
  }
  return peaks;
}

export function waveformPainter(canvas) {
  let previous, peaks;
  return (samples, {durationSec=0, playheadSec=null, analysis=null} = {}) => {
    const ctx = canvas.getContext('2d');
    const {width:w, height:h} = canvas;
    const mid = h/2;
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle = '#20273c40';
    ctx.fillRect(0,mid,w,1);
    if (!samples?.length) return;
    if (analysis?.analyzable && durationSec > 0) {
      const left = analysis.trimStart*w/durationSec;
      const right = analysis.trimEnd*w/durationSec;
      ctx.fillStyle = '#ed765229';
      ctx.fillRect(0,0,left,h);
      ctx.fillRect(right,0,w-right,h);
    }
    if (previous !== samples) {
      previous = samples;
      peaks = waveformPeaks(samples,w);
    }
    const cursor = durationSec && playheadSec != null ? w*playheadSec/durationSec : -1;
    for (let x=0; x<w; x++) {
      const y = mid - peaks[x*2+1]*(mid-14);
      const bottom = mid - peaks[x*2]*(mid-14);
      ctx.fillStyle = x < cursor ? '#00856f' : '#283653';
      ctx.fillRect(x,y,1,Math.max(1.5,bottom-y));
    }
    if (cursor >= 0) {
      ctx.fillStyle = '#dc5036';
      ctx.fillRect(cursor-1,0,2,h);
    }
  };
}

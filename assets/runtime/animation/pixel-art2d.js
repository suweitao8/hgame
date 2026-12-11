/** @typedef {{width:number, height:number, data:Uint8ClampedArray|Uint8Array}} PixelImage2D */

function rgb(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new TypeError('Expected #rrggbb');
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function luma(data, i) {
  return (2126 * data[i] + 7152 * data[i + 1] + 722 * data[i + 2]) / 10000;
}

/**
 * Compile a material ramp once. Apply in place to straight-alpha RGBA bytes
 * copied from the original atlas at load time. Alpha and hidden RGB survive.
 * @param {ReadonlyArray<readonly [number,string]>} stops Increasing [luma, '#rrggbb'] pairs from 0 to 255.
 * @param {number} [strength] Fraction of ramp color mixed into the original.
 * @returns {(rgba:Uint8ClampedArray|Uint8Array)=>void}
 */
export function createPixelRamp2D(stops, strength = 1) {
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) throw new RangeError('Expected strength in [0,1]');
  if (stops[0]?.[0] !== 0 || stops.at(-1)?.[0] !== 255) throw new RangeError('Ramp must cover 0..255');
  const table = new Uint8Array(256 * 3);
  const colors = stops.map((stop, i) => {
    if (!Number.isInteger(stop[0]) || (i && stop[0] <= stops[i - 1][0])) throw new RangeError('Expected increasing byte stops');
    return rgb(stop[1]);
  });
  for (let k = 1; k < stops.length; k++) {
    const start = stops[k - 1][0], end = stops[k][0];
    for (let v = start; v <= end; v++) {
      const t = (v - start) / (end - start);
      for (let c = 0; c < 3; c++) {
        table[3 * v + c] = Math.round(colors[k - 1][c] * (1 - t) + colors[k][c] * t);
      }
    }
  }
  return rgba => {
    if (rgba.length % 4) throw new RangeError('Incomplete RGBA pixel');
    for (let i = 0; i < rgba.length; i += 4) {
      if (!rgba[i + 3]) continue;
      const offset = Math.round(luma(rgba, i)) * 3;
      for (let c = 0; c < 3; c++) {
        rgba[i + c] = Math.round(rgba[i + c] * (1 - strength) + table[offset + c] * strength);
      }
    }
  };
}

/**
 * Bake a pixel-aligned circular light sprite with equal-width concentric bands.
 * Use additive blending on a world layer behind actors. This is a local glow,
 * with no geometry occlusion or per-frame lighting pass.
 * @param {number} radius Integer pixels, 1..1024.
 * @param {string} color Hex #rrggbb.
 * @param {readonly number[]} bands Non-increasing alpha bytes from center to edge.
 */
export function createPixelLight2D(radius, color, bands) {
  if (!Number.isInteger(radius) || radius < 1 || radius > 1024) throw new RangeError('Expected radius in 1..1024');
  if (!bands.length || bands.length > radius || bands.some((v, i) =>
    !Number.isInteger(v) || v < 0 || v > 255 || (i && v > bands[i - 1]))) {
    throw new RangeError('Expected 1..radius non-increasing alpha bytes');
  }
  const width = 2 * radius;
  const data = new Uint8ClampedArray(width * width * 4);
  const channels = rgb(color);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
      if (d >= radius) continue;
      const i = (y * width + x) * 4;
      data.set(channels, i);
      data[i + 3] = bands[Math.floor(d * bands.length / radius)];
    }
  }
  return { width, height: width, data };
}

function checkImage({ width, height, data }) {
  if (![width, height].every(n => Number.isInteger(n) && n > 0) || data.length !== width * height * 4) {
    throw new RangeError('Invalid RGBA image dimensions');
  }
}

/**
 * Audit an integer crop. Mean luma and RGB count exclude transparent pixels.
 * Changed counts RGBA differences against a matching reference, ignoring hidden RGB.
 * @param {PixelImage2D} image
 * @param {{x:number,y:number,width:number,height:number}} rect
 * @param {PixelImage2D} [reference]
 */
export function measurePixelRegion2D(image, rect, reference) {
  checkImage(image);
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 1 || height < 1 ||
      x + width > image.width || y + height > image.height) throw new RangeError('Invalid pixel region');
  if (reference) {
    checkImage(reference);
    if (image.width !== reference.width || image.height !== reference.height) throw new RangeError('Reference size mismatch');
  }
  const a = image.data, b = reference?.data, colors = new Set();
  let visible = 0, sum = 0, changed = 0;
  for (let row = y; row < y + height; row++) {
    let i = (row * image.width + x) * 4;
    for (let col = 0; col < width; col++, i += 4) {
      if (a[i + 3]) {
        visible++;
        sum += luma(a, i);
        colors.add((a[i] << 16) | (a[i + 1] << 8) | a[i + 2]);
      }
      if (b && (a[i + 3] !== b[i + 3] || (a[i + 3] &&
        (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2])))) changed++;
    }
  }
  return { visible, colors: colors.size, meanLuma: visible ? sum / visible : 0, changed: reference ? changed : undefined };
}

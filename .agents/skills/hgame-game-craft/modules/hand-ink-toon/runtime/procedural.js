// Ported from GameHub MessengerVisualLab procedural.ts; keep visual constants in sync.
function hashGrid(x, y, seed) {
    let value = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ seed;
    value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
    value = Math.imul(value ^ (value >>> 12), 0x297a2d39);
    value ^= value >>> 15;
    return (value >>> 0) / 4_294_967_295;
}
function smooth(value) {
    return value * value * (3 - 2 * value);
}
function valueNoise(x, y, cells, seed) {
    const scaledX = x * cells;
    const scaledY = y * cells;
    const x0 = ((Math.floor(scaledX) % cells) + cells) % cells;
    const y0 = ((Math.floor(scaledY) % cells) + cells) % cells;
    const x1 = (x0 + 1) % cells;
    const y1 = (y0 + 1) % cells;
    const tx = smooth(scaledX - Math.floor(scaledX));
    const ty = smooth(scaledY - Math.floor(scaledY));
    const top = hashGrid(x0, y0, seed) * (1 - tx) + hashGrid(x1, y0, seed) * tx;
    const bottom = hashGrid(x0, y1, seed) * (1 - tx) + hashGrid(x1, y1, seed) * tx;
    return top * (1 - ty) + bottom * ty;
}
/** A deterministic, seamless fractal noise tile. It contains no source-site assets. */
export function createCloudNoiseData(size = 256, seed = 0x51a7) {
    if (!Number.isInteger(size) || size < 16)
        throw new RangeError('Noise size must be an integer >= 16.');
    const data = new Uint8Array(size * size);
    const octaves = [
        { cells: 5, weight: 0.43 },
        { cells: 11, weight: 0.28 },
        { cells: 23, weight: 0.18 },
        { cells: 47, weight: 0.11 },
    ];
    const totalWeight = octaves.reduce((sum, octave) => sum + octave.weight, 0);
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            const u = x / size;
            const v = y / size;
            // Low-frequency domain warping produces broken irregular wisps instead
            // of evenly repeated round value-noise blobs. Both warp and base FBM
            // wrap around the tile, keeping the sky dome's longitude seam hidden.
            const warpX = (valueNoise(u, v, 3, seed + 83) - 0.5) * 0.13;
            const warpY = (valueNoise(u, v, 3, seed + 127) - 0.5) * 0.09;
            let value = 0;
            for (const octave of octaves) {
                value += valueNoise(u + warpX, v + warpY, octave.cells, seed + octave.cells * 101) * octave.weight;
            }
            // The source sky multiplies two samples of its cloud texture. Bias this
            // procedural tile slightly darker so the same 0.27 threshold does not
            // turn the entire sky into one continuous cloud bank.
            // Bias the generated tile towards smaller isolated cloud bands so the
            // double-sample product at the source 0.27 cutoff remains mostly sky.
            const shaped = Math.pow(value / totalWeight, 1.5);
            data[y * size + x] = Math.round(Math.min(1, Math.max(0, shaped)) * 255);
        }
    }
    return data;
}
/** Red-channel ramp consumed by MeshToonMaterial's gradientMap. */
export function createGradientData(levels) {
    if (!Number.isInteger(levels) || levels < 2 || levels > 256) {
        throw new RangeError('Gradient levels must be an integer between 2 and 256.');
    }
    const data = new Uint8Array(levels);
    for (let index = 0; index < levels; index += 1) {
        data[index] = Math.round((index / (levels - 1)) * 255);
    }
    return data;
}
/** A compact original color-grade LUT in RGBA byte layout, indexed red-fastest. */
export function createColorLutData(size = 16) {
    if (!Number.isInteger(size) || size < 2 || size > 64) {
        throw new RangeError('LUT size must be an integer between 2 and 64.');
    }
    const data = new Uint8Array(size * size * size * 4);
    let offset = 0;
    for (let blue = 0; blue < size; blue += 1) {
        for (let green = 0; green < size; green += 1) {
            for (let red = 0; red < size; red += 1) {
                const channels = [red / (size - 1), green / (size - 1), blue / (size - 1)];
                const redChannel = channels[0];
                const greenChannel = channels[1];
                const blueChannel = channels[2];
                const luminance = redChannel * 0.2126 + greenChannel * 0.7152 + blueChannel * 0.0722;
                const graded = channels.map((channel, index) => {
                    const saturation = luminance + (channel - luminance) * 0.81;
                    const contrast = (saturation - 0.5) * 0.97 + 0.5;
                    const tint = index === 0 ? -0.005 : index === 1 ? 0.006 : 0.002;
                    return Math.round(Math.min(1, Math.max(0, contrast + tint)) * 255);
                });
                data[offset] = graded[0] ?? 0;
                data[offset + 1] = graded[1] ?? 0;
                data[offset + 2] = graded[2] ?? 0;
                data[offset + 3] = 255;
                offset += 4;
            }
        }
    }
    return data;
}

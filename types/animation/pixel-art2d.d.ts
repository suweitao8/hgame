/**
 * Compile a material ramp once. Apply in place to straight-alpha RGBA bytes
 * copied from the original atlas at load time. Alpha and hidden RGB survive.
 * @param {ReadonlyArray<readonly [number,string]>} stops Increasing [luma, '#rrggbb'] pairs from 0 to 255.
 * @param {number} [strength] Fraction of ramp color mixed into the original.
 * @returns {(rgba:Uint8ClampedArray|Uint8Array)=>void}
 */
export function createPixelRamp2D(stops: ReadonlyArray<readonly [number, string]>, strength?: number | undefined): (rgba: Uint8ClampedArray | Uint8Array) => void;
/**
 * Bake a pixel-aligned circular light sprite with equal-width concentric bands.
 * Use additive blending on a world layer behind actors. This is a local glow,
 * with no geometry occlusion or per-frame lighting pass.
 * @param {number} radius Integer pixels, 1..1024.
 * @param {string} color Hex #rrggbb.
 * @param {readonly number[]} bands Non-increasing alpha bytes from center to edge.
 */
export function createPixelLight2D(radius: number, color: string, bands: readonly number[]): {
    width: number;
    height: number;
    data: Uint8ClampedArray;
};
/**
 * Audit an integer crop. Mean luma and RGB count exclude transparent pixels.
 * Changed counts RGBA differences against a matching reference, ignoring hidden RGB.
 * @param {PixelImage2D} image
 * @param {{x:number,y:number,width:number,height:number}} rect
 * @param {PixelImage2D} [reference]
 */
export function measurePixelRegion2D(image: PixelImage2D, rect: {
    x: number;
    y: number;
    width: number;
    height: number;
}, reference?: PixelImage2D | undefined): {
    visible: number;
    colors: number;
    meanLuma: number;
    changed: number | undefined;
};
export type PixelImage2D = {
    width: number;
    height: number;
    data: Uint8ClampedArray | Uint8Array;
};

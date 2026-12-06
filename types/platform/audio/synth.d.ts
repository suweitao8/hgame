/**
 * Returns the output calibration multiplier for a procedural synth waveform.
 * @param {string} [wave='sine']
 * @param {{ rawUncalibrated?: boolean }} [options]
 * @returns {number}
 */
export function getSynthCalibrationGain(wave?: string | undefined, options?: {
    rawUncalibrated?: boolean;
} | undefined): number;
/**
 * Computes a chromatic pitch multiplier for combo chains (`step = 0..16`, 1 semitone per step).
 * @param {number} [step=0]
 * @returns {number}
 */
export function getComboStepPitchFactor(step?: number | undefined): number;
export function resolveSynthPreset(presetOrConfig: any): any;
/**
 * Pure CPU PCM synthesis for deterministic testing or offline AudioBuffer creation.
 * @param {string|object} presetOrConfig
 * @param {{ sampleRate?: number, pitchFactor?: number, step?: number | null, voiceTone?: 'high' | 'mid' | 'low', volume?: number, seed?: number, rawUncalibrated?: boolean }} [options]
 * @returns {Float32Array}
 */
export function synthesizeSfxPcm(presetOrConfig: string | object, { sampleRate, pitchFactor, step, voiceTone, volume, seed, rawUncalibrated, }?: {
    sampleRate?: number;
    pitchFactor?: number;
    step?: number | null;
    voiceTone?: "high" | "mid" | "low";
    volume?: number;
    seed?: number;
    rawUncalibrated?: boolean;
} | undefined): Float32Array;
/**
 * Plays a procedural SFX preset on an active WebAudio context and destination node.
 * @param {AudioContext|null} audioCtx
 * @param {AudioNode|null} destination
 * @param {string|object} presetOrConfig
 * @param {import('../audio.js').SynthPlayOptions} [options]
 */
export function playSynthPresetOnContext(audioCtx: AudioContext | null, destination: AudioNode | null, presetOrConfig: string | object, options?: import("../audio.js").SynthPlayOptions | undefined): {
    preset: any;
    pitchFactor: number;
    duration: number;
    played: boolean;
    stop(): void;
};
/**
 * Standalone zero-asset procedural WebAudio SFX synthesizer with headless fallback.
 * @param {{ AudioContextClass?: typeof AudioContext, context?: AudioContext, destination?: AudioNode, volume?: number, pitchJitter?: number, gainJitter?: number, random?: () => number }} [options]
 */
export function createSynthSfx({ AudioContextClass, context, destination, volume, pitchJitter, gainJitter, random, }?: {
    AudioContextClass?: typeof AudioContext;
    context?: AudioContext;
    destination?: AudioNode;
    volume?: number;
    pitchJitter?: number;
    gainJitter?: number;
    random?: () => number;
} | undefined): Readonly<{
    readonly available: boolean;
    readonly volume: any;
    readonly muted: boolean;
    presets: Readonly<{
        hit: Readonly<{
            wave: "triangle";
            freqStart: 190;
            freqEnd: 46;
            duration: 0.095;
            gain: 0.65;
            noiseMix: 0.45;
            filterType: "bandpass";
            filterStartHz: 1100;
            filterEndHz: 320;
            attack: 0.002;
        }>;
        slash: Readonly<{
            wave: "sine";
            freqStart: 420;
            freqEnd: 150;
            duration: 0.13;
            gain: 0.45;
            noiseMix: 0.85;
            filterType: "bandpass";
            filterStartHz: 2400;
            filterEndHz: 480;
            attack: 0.004;
        }>;
        shoot: Readonly<{
            wave: "square";
            freqStart: 560;
            freqEnd: 120;
            duration: 0.11;
            gain: 0.42;
            noiseMix: 0.35;
            filterType: "lowpass";
            filterStartHz: 3200;
            filterEndHz: 600;
            attack: 0.002;
        }>;
        explosion: Readonly<{
            wave: "sawtooth";
            freqStart: 115;
            freqEnd: 24;
            duration: 0.42;
            gain: 0.75;
            noiseMix: 0.8;
            filterType: "lowpass";
            filterStartHz: 1200;
            filterEndHz: 120;
            attack: 0.004;
        }>;
        pickup: Readonly<{
            wave: "triangle";
            freqStart: 660;
            freqEnd: 990;
            steps: number[];
            duration: 0.14;
            gain: 0.45;
            noiseMix: 0;
            filterType: "lowpass";
            filterStartHz: 6000;
            filterEndHz: 6000;
            attack: 0.003;
        }>;
        powerup: Readonly<{
            wave: "triangle";
            freqStart: 440;
            freqEnd: 880;
            steps: number[];
            duration: 0.32;
            gain: 0.5;
            noiseMix: 0.05;
            filterType: "lowpass";
            filterStartHz: 7000;
            filterEndHz: 7000;
            attack: 0.005;
        }>;
        click: Readonly<{
            wave: "sine";
            freqStart: 1150;
            freqEnd: 620;
            duration: 0.032;
            gain: 0.35;
            noiseMix: 0.15;
            filterType: "highpass";
            filterStartHz: 500;
            filterEndHz: 500;
            attack: 0.001;
        }>;
        hurt: Readonly<{
            wave: "sawtooth";
            freqStart: 250;
            freqEnd: 70;
            duration: 0.18;
            gain: 0.55;
            noiseMix: 0.4;
            filterType: "lowpass";
            filterStartHz: 1800;
            filterEndHz: 260;
            attack: 0.002;
        }>;
        laser: Readonly<{
            wave: "sawtooth";
            freqStart: 940;
            freqEnd: 170;
            duration: 0.16;
            gain: 0.4;
            noiseMix: 0.1;
            filterType: "bandpass";
            filterStartHz: 2600;
            filterEndHz: 520;
            attack: 0.002;
        }>;
        jump: Readonly<{
            wave: "sine";
            freqStart: 210;
            freqEnd: 540;
            duration: 0.14;
            gain: 0.45;
            noiseMix: 0;
            filterType: "lowpass";
            filterStartHz: 4000;
            filterEndHz: 4000;
            attack: 0.004;
        }>;
        comboStep: Readonly<{
            wave: "triangle";
            freqStart: 523.25;
            freqEnd: 783.99;
            steps: number[];
            duration: 0.11;
            gain: 0.44;
            noiseMix: 0.02;
            filterType: "lowpass";
            filterStartHz: 6500;
            filterEndHz: 5200;
            attack: 0.002;
        }>;
        textBlip: Readonly<{
            wave: "triangle";
            freqStart: 620;
            freqEnd: 540;
            duration: 0.042;
            gain: 0.34;
            noiseMix: 0.04;
            filterType: "lowpass";
            filterStartHz: 4200;
            filterEndHz: 3200;
            attack: 0.002;
        }>;
        microTick: Readonly<{
            wave: "sine";
            freqStart: 1420;
            freqEnd: 960;
            duration: 0.022;
            gain: 0.3;
            noiseMix: 0.12;
            filterType: "highpass";
            filterStartHz: 700;
            filterEndHz: 700;
            attack: 0.001;
        }>;
        heartbeat: Readonly<{
            wave: "sine";
            freqStart: 72;
            freqEnd: 46;
            steps: number[];
            duration: 0.42;
            gain: 0.72;
            noiseMix: 0.04;
            filterType: "lowpass";
            filterStartHz: 240;
            filterEndHz: 120;
            attack: 0.01;
        }>;
        retroOneUp: Readonly<{
            wave: "square";
            freqStart: 329.63;
            freqEnd: 783.99;
            steps: number[];
            duration: 0.42;
            gain: 0.36;
            noiseMix: 0;
            filterType: "lowpass";
            filterStartHz: 5200;
            filterEndHz: 5200;
            attack: 0.002;
        }>;
        retroClear: Readonly<{
            wave: "square";
            freqStart: 523.25;
            freqEnd: 1046.5;
            steps: number[];
            duration: 0.48;
            gain: 0.38;
            noiseMix: 0;
            filterType: "lowpass";
            filterStartHz: 5600;
            filterEndHz: 5600;
            attack: 0.003;
        }>;
        dash: Readonly<{
            wave: "sine";
            freqStart: 320;
            freqEnd: 110;
            duration: 0.14;
            gain: 0.48;
            noiseMix: 0.88;
            filterType: "bandpass";
            filterStartHz: 1900;
            filterEndHz: 520;
            attack: 0.006;
        }>;
        block: Readonly<{
            wave: "triangle";
            freqStart: 880;
            freqEnd: 340;
            steps: number[];
            duration: 0.11;
            gain: 0.56;
            noiseMix: 0.35;
            filterType: "bandpass";
            filterStartHz: 2800;
            filterEndHz: 1100;
            attack: 0.001;
        }>;
        crit: Readonly<{
            wave: "sawtooth";
            freqStart: 620;
            freqEnd: 92;
            steps: number[];
            duration: 0.19;
            gain: 0.68;
            noiseMix: 0.5;
            filterType: "bandpass";
            filterStartHz: 3200;
            filterEndHz: 420;
            attack: 0.001;
        }>;
        coin: Readonly<{
            wave: "sine";
            freqStart: 987.77;
            freqEnd: 1318.51;
            steps: number[];
            duration: 0.15;
            gain: 0.42;
            noiseMix: 0;
            filterType: "lowpass";
            filterStartHz: 7200;
            filterEndHz: 6000;
            attack: 0.002;
        }>;
        card: Readonly<{
            wave: "triangle";
            freqStart: 480;
            freqEnd: 260;
            duration: 0.075;
            gain: 0.38;
            noiseMix: 0.85;
            filterType: "highpass";
            filterStartHz: 1400;
            filterEndHz: 900;
            attack: 0.003;
        }>;
        cast: Readonly<{
            wave: "sine";
            freqStart: 280;
            freqEnd: 780;
            steps: number[];
            duration: 0.28;
            gain: 0.46;
            noiseMix: 0.2;
            filterType: "bandpass";
            filterStartHz: 900;
            filterEndHz: 3600;
            attack: 0.012;
        }>;
        step: Readonly<{
            wave: "sine";
            freqStart: 135;
            freqEnd: 58;
            duration: 0.055;
            gain: 0.34;
            noiseMix: 0.6;
            filterType: "lowpass";
            filterStartHz: 650;
            filterEndHz: 220;
            attack: 0.002;
        }>;
        defeat: Readonly<{
            wave: "triangle";
            freqStart: 392;
            freqEnd: 196;
            steps: number[];
            duration: 0.56;
            gain: 0.48;
            noiseMix: 0.08;
            filterType: "lowpass";
            filterStartHz: 2600;
            filterEndHz: 900;
            attack: 0.008;
        }>;
    }>;
    unlock: () => Promise<boolean>;
    play: (presetOrConfig: any, overrides?: {}) => {
        preset: any;
        pitchFactor: number;
        duration: number;
        played: boolean;
        stop(): void;
    };
    renderPcm: typeof synthesizeSfxPcm;
    setVolume: (v: any) => void;
    setMuted: (nextMuted: any) => void;
    dispose: () => void;
}>;
/** Baseline -14 dB attenuation so procedural synth aligns with -16 LUFS mastered MP3s. */
export const SYNTH_BASE_ATTENUATION_DB: -14;
/** Extra -3 dB attenuation for harmonically dense square / sawtooth waveforms. */
export const SYNTH_HARSH_WAVE_ATTENUATION_DB: -3;
export const SYNTH_BASE_ATTENUATION_LINEAR: number;
export const SYNTH_HARSH_WAVE_FACTOR: number;
/**
 * Built-in procedural sound presets.
 */
export const SYNTH_PRESETS: Readonly<{
    hit: Readonly<{
        wave: "triangle";
        freqStart: 190;
        freqEnd: 46;
        duration: 0.095;
        gain: 0.65;
        noiseMix: 0.45;
        filterType: "bandpass";
        filterStartHz: 1100;
        filterEndHz: 320;
        attack: 0.002;
    }>;
    slash: Readonly<{
        wave: "sine";
        freqStart: 420;
        freqEnd: 150;
        duration: 0.13;
        gain: 0.45;
        noiseMix: 0.85;
        filterType: "bandpass";
        filterStartHz: 2400;
        filterEndHz: 480;
        attack: 0.004;
    }>;
    shoot: Readonly<{
        wave: "square";
        freqStart: 560;
        freqEnd: 120;
        duration: 0.11;
        gain: 0.42;
        noiseMix: 0.35;
        filterType: "lowpass";
        filterStartHz: 3200;
        filterEndHz: 600;
        attack: 0.002;
    }>;
    explosion: Readonly<{
        wave: "sawtooth";
        freqStart: 115;
        freqEnd: 24;
        duration: 0.42;
        gain: 0.75;
        noiseMix: 0.8;
        filterType: "lowpass";
        filterStartHz: 1200;
        filterEndHz: 120;
        attack: 0.004;
    }>;
    pickup: Readonly<{
        wave: "triangle";
        freqStart: 660;
        freqEnd: 990;
        steps: number[];
        duration: 0.14;
        gain: 0.45;
        noiseMix: 0;
        filterType: "lowpass";
        filterStartHz: 6000;
        filterEndHz: 6000;
        attack: 0.003;
    }>;
    powerup: Readonly<{
        wave: "triangle";
        freqStart: 440;
        freqEnd: 880;
        steps: number[];
        duration: 0.32;
        gain: 0.5;
        noiseMix: 0.05;
        filterType: "lowpass";
        filterStartHz: 7000;
        filterEndHz: 7000;
        attack: 0.005;
    }>;
    click: Readonly<{
        wave: "sine";
        freqStart: 1150;
        freqEnd: 620;
        duration: 0.032;
        gain: 0.35;
        noiseMix: 0.15;
        filterType: "highpass";
        filterStartHz: 500;
        filterEndHz: 500;
        attack: 0.001;
    }>;
    hurt: Readonly<{
        wave: "sawtooth";
        freqStart: 250;
        freqEnd: 70;
        duration: 0.18;
        gain: 0.55;
        noiseMix: 0.4;
        filterType: "lowpass";
        filterStartHz: 1800;
        filterEndHz: 260;
        attack: 0.002;
    }>;
    laser: Readonly<{
        wave: "sawtooth";
        freqStart: 940;
        freqEnd: 170;
        duration: 0.16;
        gain: 0.4;
        noiseMix: 0.1;
        filterType: "bandpass";
        filterStartHz: 2600;
        filterEndHz: 520;
        attack: 0.002;
    }>;
    jump: Readonly<{
        wave: "sine";
        freqStart: 210;
        freqEnd: 540;
        duration: 0.14;
        gain: 0.45;
        noiseMix: 0;
        filterType: "lowpass";
        filterStartHz: 4000;
        filterEndHz: 4000;
        attack: 0.004;
    }>;
    comboStep: Readonly<{
        wave: "triangle";
        freqStart: 523.25;
        freqEnd: 783.99;
        steps: number[];
        duration: 0.11;
        gain: 0.44;
        noiseMix: 0.02;
        filterType: "lowpass";
        filterStartHz: 6500;
        filterEndHz: 5200;
        attack: 0.002;
    }>;
    textBlip: Readonly<{
        wave: "triangle";
        freqStart: 620;
        freqEnd: 540;
        duration: 0.042;
        gain: 0.34;
        noiseMix: 0.04;
        filterType: "lowpass";
        filterStartHz: 4200;
        filterEndHz: 3200;
        attack: 0.002;
    }>;
    microTick: Readonly<{
        wave: "sine";
        freqStart: 1420;
        freqEnd: 960;
        duration: 0.022;
        gain: 0.3;
        noiseMix: 0.12;
        filterType: "highpass";
        filterStartHz: 700;
        filterEndHz: 700;
        attack: 0.001;
    }>;
    heartbeat: Readonly<{
        wave: "sine";
        freqStart: 72;
        freqEnd: 46;
        steps: number[];
        duration: 0.42;
        gain: 0.72;
        noiseMix: 0.04;
        filterType: "lowpass";
        filterStartHz: 240;
        filterEndHz: 120;
        attack: 0.01;
    }>;
    retroOneUp: Readonly<{
        wave: "square";
        freqStart: 329.63;
        freqEnd: 783.99;
        steps: number[];
        duration: 0.42;
        gain: 0.36;
        noiseMix: 0;
        filterType: "lowpass";
        filterStartHz: 5200;
        filterEndHz: 5200;
        attack: 0.002;
    }>;
    retroClear: Readonly<{
        wave: "square";
        freqStart: 523.25;
        freqEnd: 1046.5;
        steps: number[];
        duration: 0.48;
        gain: 0.38;
        noiseMix: 0;
        filterType: "lowpass";
        filterStartHz: 5600;
        filterEndHz: 5600;
        attack: 0.003;
    }>;
    dash: Readonly<{
        wave: "sine";
        freqStart: 320;
        freqEnd: 110;
        duration: 0.14;
        gain: 0.48;
        noiseMix: 0.88;
        filterType: "bandpass";
        filterStartHz: 1900;
        filterEndHz: 520;
        attack: 0.006;
    }>;
    block: Readonly<{
        wave: "triangle";
        freqStart: 880;
        freqEnd: 340;
        steps: number[];
        duration: 0.11;
        gain: 0.56;
        noiseMix: 0.35;
        filterType: "bandpass";
        filterStartHz: 2800;
        filterEndHz: 1100;
        attack: 0.001;
    }>;
    crit: Readonly<{
        wave: "sawtooth";
        freqStart: 620;
        freqEnd: 92;
        steps: number[];
        duration: 0.19;
        gain: 0.68;
        noiseMix: 0.5;
        filterType: "bandpass";
        filterStartHz: 3200;
        filterEndHz: 420;
        attack: 0.001;
    }>;
    coin: Readonly<{
        wave: "sine";
        freqStart: 987.77;
        freqEnd: 1318.51;
        steps: number[];
        duration: 0.15;
        gain: 0.42;
        noiseMix: 0;
        filterType: "lowpass";
        filterStartHz: 7200;
        filterEndHz: 6000;
        attack: 0.002;
    }>;
    card: Readonly<{
        wave: "triangle";
        freqStart: 480;
        freqEnd: 260;
        duration: 0.075;
        gain: 0.38;
        noiseMix: 0.85;
        filterType: "highpass";
        filterStartHz: 1400;
        filterEndHz: 900;
        attack: 0.003;
    }>;
    cast: Readonly<{
        wave: "sine";
        freqStart: 280;
        freqEnd: 780;
        steps: number[];
        duration: 0.28;
        gain: 0.46;
        noiseMix: 0.2;
        filterType: "bandpass";
        filterStartHz: 900;
        filterEndHz: 3600;
        attack: 0.012;
    }>;
    step: Readonly<{
        wave: "sine";
        freqStart: 135;
        freqEnd: 58;
        duration: 0.055;
        gain: 0.34;
        noiseMix: 0.6;
        filterType: "lowpass";
        filterStartHz: 650;
        filterEndHz: 220;
        attack: 0.002;
    }>;
    defeat: Readonly<{
        wave: "triangle";
        freqStart: 392;
        freqEnd: 196;
        steps: number[];
        duration: 0.56;
        gain: 0.48;
        noiseMix: 0.08;
        filterType: "lowpass";
        filterStartHz: 2600;
        filterEndHz: 900;
        attack: 0.008;
    }>;
}>;

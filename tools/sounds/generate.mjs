#!/usr/bin/env node
// Generates the RosTalk event-sound bank (stage P34: one set of 17 motifs;
// stage P36 adds the mention cue as the 18th; stage P40 replaces that motif
// with a new "uh-oh" voice).
//
// The assets are synthesised offline by this script rather than taken from a
// sample library: the whole bank is a handful of short cues, and a
// deterministic generator keeps them one family (same level, same attack,
// no harsh highs) and reviewable in git. The output is dedicated to the
// public domain (CC0-1.0); see
// client/src-tauri/crates/voice/assets/sounds/LICENSE.md.
//
// Stage P34 uses one set: every event has its own motif, and any two events
// differ in at least two of voice, rhythm, pitch contour and length, so no cue
// is a copy or an inversion of another. The voice crate's pairwise correlation
// over 1 ms block means catches copies and rhythm-preserving inversions;
// transpositions are kept apart by the motif table, not by that test (OCR L2).
//
// Stage P36: a mention is its own cue and its own settings group, played by the
// core like every other cue. Stage P40 gives it the "uh-oh" motif: two short
// syllables, the second longer, both gliding down in the new wooden `bloop`
// voice. Three mention candidates are written next to the bank (A, B and C); A
// is the one embedded in the client, and the owner can replace it with B or C
// without a code change.
//
// Usage: node tools/sounds/generate.mjs
//
// Format: RIFF/WAVE, 16-bit PCM, mono, 48 kHz — exactly what the client's WAV
// parser expects (`client/src-tauri/crates/voice/src/sounds.rs`).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RATE = 48_000;
const MAX_MS = 400;
const ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "client",
  "src-tauri",
  "crates",
  "voice",
  "assets",
  "sounds",
);
/** Mention candidates for the owner's listening test; A is also in the bank. */
const CANDIDATE_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "docs",
  "assets",
  "p40",
  "mention-candidates",
);

const TAU = Math.PI * 2;

/** Deterministic LCG so a rerun produces byte-identical files. */
function noiseSource(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000 * 2 - 1;
  };
}

/** One-pole low-pass; used to keep the cues free of harsh upper harmonics. */
function lowPass(samples, cutoff) {
  const alpha = 1 - Math.exp((-TAU * cutoff) / RATE);
  let value = 0;
  for (let index = 0; index < samples.length; index += 1) {
    value += alpha * (samples[index] - value);
    samples[index] = value;
  }
}

function envelope(length, attackMs, decayMs) {
  const attack = Math.max(1, Math.round((attackMs * RATE) / 1000));
  const decay = Math.max(1, Math.round((decayMs * RATE) / 1000));
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const rise = index < attack ? index / attack : 1;
    // Exponential tail with a short cosine smoothing at the very end.
    const tail = Math.exp(-(index - attack) / decay);
    const fadeOut = Math.min(1, (length - index) / (0.006 * RATE));
    out[index] = Math.max(0, rise * tail * Math.min(1, fadeOut));
  }
  return out;
}

/**
 * A struck tone: fundamental plus two quiet partials. The rounded voice of the
 * channel and message cues.
 */
function tone(frequency, durationMs, { level = 1 } = {}) {
  const length = Math.round((durationMs * RATE) / 1000);
  const samples = new Float32Array(length);
  const env = envelope(length, 7, durationMs * 0.3);
  const partials = [
    [1, 1],
    [2, 0.22],
    [3.01, 0.05],
  ];
  for (let index = 0; index < length; index += 1) {
    let value = 0;
    for (const [ratio, amount] of partials) {
      value += Math.sin(TAU * frequency * ratio * (index / RATE)) * amount;
    }
    samples[index] = value * env[index] * level;
  }
  lowPass(samples, 4_400);
  return samples;
}

/** A muted wooden knock: a short low sine with a noise transient. */
function knock(frequency, durationMs, { level = 1 } = {}) {
  const length = Math.round((durationMs * RATE) / 1000);
  const samples = new Float32Array(length);
  const env = envelope(length, 3, durationMs * 0.25);
  const noise = noiseSource(Math.round(frequency) * 31 + length);
  for (let index = 0; index < length; index += 1) {
    const body = Math.sin(TAU * frequency * (index / RATE)) * env[index];
    const click = noise() * Math.max(0, 1 - index / (0.01 * RATE)) * env[index];
    samples[index] = (body + click * 0.35) * level;
  }
  lowPass(samples, 1_600);
  return samples;
}

/** A very short filtered tick for push-to-talk and the stream viewer cue. */
function tick(frequency, durationMs, { level = 1 } = {}) {
  const length = Math.round((durationMs * RATE) / 1000);
  const samples = new Float32Array(length);
  const env = envelope(length, 2, durationMs * 0.35);
  const noise = noiseSource(frequency * 7 + length);
  for (let index = 0; index < length; index += 1) {
    const body = Math.sin(TAU * frequency * (index / RATE)) * 0.6;
    samples[index] = (body + noise() * 0.4) * env[index] * level;
  }
  lowPass(samples, 1_200);
  return samples;
}

/**
 * A gliding sine: the pitch bends from one frequency to another. Distinct from
 * the struck voices — no noise transient, no harmonic partials, audibly a
 * "sweep" — and the only voice used for glides.
 */
function chirp(startHz, durationMs, { level = 1, toFrequency } = {}) {
  const endHz = toFrequency ?? startHz;
  const length = Math.round((durationMs * RATE) / 1000);
  const samples = new Float32Array(length);
  const env = envelope(length, 8, durationMs * 0.45);
  let phase = 0;
  for (let index = 0; index < length; index += 1) {
    const position = length <= 1 ? 1 : index / (length - 1);
    const frequency = startHz + (endHz - startHz) * position;
    phase += (TAU * frequency) / RATE;
    samples[index] = Math.sin(phase) * env[index] * level;
  }
  lowPass(samples, 3_600);
  return samples;
}

/**
 * A soft wooden "bloop": a sine with a light second harmonic, a fast attack,
 * a short downward glide inside the syllable and a quick decay. A knuckle on a
 * wooden box rather than a struck tone or a pure sweep, so the mention cue is
 * told apart from the other events by its voice as well as by its rhythm.
 */
function bloop(frequency, durationMs, { level = 1, toFrequency, glide = 0.1 } = {}) {
  const startHz = frequency;
  const endHz = toFrequency ?? frequency * (1 - glide);
  const length = Math.round((durationMs * RATE) / 1000);
  const samples = new Float32Array(length);
  // A 4 ms attack: fast enough to sound struck, slow enough not to click.
  const env = envelope(length, 4, durationMs * 0.32);
  let phase = 0;
  for (let index = 0; index < length; index += 1) {
    const position = length <= 1 ? 1 : index / (length - 1);
    const current = startHz + (endHz - startHz) * position;
    phase += (TAU * current) / RATE;
    samples[index] =
      (Math.sin(phase) + 0.18 * Math.sin(2 * phase)) * env[index] * level;
  }
  // Cut the upper partials so the wooden body stays soft, not bright.
  lowPass(samples, 2_400);
  return samples;
}

function place(target, source, offsetMs) {
  const offset = Math.round((offsetMs * RATE) / 1000);
  for (let index = 0; index < source.length; index += 1) {
    const at = offset + index;
    if (at >= target.length) {
      break;
    }
    target[at] += source[index];
  }
}

const VOICES = { tone, knock, tick, chirp, bloop };
/** Builds one cue from layered notes; every cue is capped at 400 ms. */
function render(spec) {
  const length = Math.min(
    Math.round((MAX_MS * RATE) / 1000),
    Math.round((spec.durationMs * RATE) / 1000),
  );
  const out = new Float32Array(length);
  const generate = VOICES[spec.voice];
  for (const note of spec.notes) {
    const layer = generate(note.frequency, note.durationMs, {
      level: note.level ?? 1,
      toFrequency: note.toFrequency,
    });
    place(out, layer, note.atMs ?? 0);
  }
  // Equalise the family: every cue peaks at the same level so the per-event
  // volume slider means the same thing across the whole bank. Short cues get a
  // slightly lower peak, which sounds as loud as a long decaying tail.
  let peak = 0;
  for (const sample of out) {
    peak = Math.max(peak, Math.abs(sample));
  }
  const target = spec.voice === "tick" ? 0.32 : 0.46;
  const gain = peak > 0 ? target / peak : 0;
  const pcm = Buffer.alloc(out.length * 2);
  for (let index = 0; index < out.length; index += 1) {
    const value = Math.max(-1, Math.min(1, out[index] * gain));
    pcm.writeInt16LE(Math.round(value * 32767), index * 2);
  }
  return { pcm, durationMs: (out.length / RATE) * 1000 };
}

function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// The event names match `EventSound` in the voice crate and its file names.
// One motif per event. The `motif` column states how the cue differs from its
// closest neighbours; two families share a voice only when voice, rhythm,
// contour and length give at least two separating dimensions:
//
//   channel    — self_join (2 rising tones) / self_leave (3 fast falling tones)
//                user_join (2 rising knocks) / user_leave (2 falling ticks);
//   microphone — mic_off (single low knock) / mic_on (single high tone);
//   sound      — sound_off (1 falling glide) / sound_on (2 rising glides);
//   streams    — stream_started (3 rising knocks, 240 ms)
//                self_stream_started (3 rising glides)
//                self_stream_ended (2 falling tones)
//                stream_viewer_joined (double flat tick);
//   messages   — direct_message (3 tones, up-down-up);
//   connection — connection_lost (2 slow falling knocks, 380 ms)
//                connection_restored (3 slow rising knocks, 400 ms);
//   ptt        — ptt_down (single flat tick, 40 ms)
//                ptt_up (single rising glide, 55 ms);
//   mention    — mention (two short falling bloops, short then long, 370 ms).
//
// The mention cue is the 18th event (stage P36). Stage P40 replaces its rising
// bell pair with the ICQ-style "uh-oh": two short wooden bloops that each glide
// down, the second longer than the first. Three candidates share the bloop
// voice; A is embedded in the bank, B and C are for the owner's listening test.
// A candidate can become the shipped cue by copying its file over
// `mention.wav`: no code changes are needed.
const MENTION_CANDIDATES = {
  A: {
    voice: "bloop",
    durationMs: 370,
    motif: "two falling bloops, short then long",
    notes: [
      { frequency: 740.0, toFrequency: 666.0, durationMs: 120, atMs: 0, level: 0.95 },
      { frequency: 587.33, toFrequency: 528.6, durationMs: 240, atMs: 130, level: 0.85 },
    ],
  },
  B: {
    voice: "bloop",
    durationMs: 380,
    motif: "two falling bloops, short then long, lower pair",
    notes: [
      { frequency: 659.25, toFrequency: 580.14, durationMs: 110, atMs: 0, level: 0.9 },
      { frequency: 523.25, toFrequency: 470.93, durationMs: 260, atMs: 120, level: 0.85 },
    ],
  },
  C: {
    voice: "bloop",
    durationMs: 360,
    motif: "two falling bloops, short then long, brighter pair",
    notes: [
      { frequency: 830.61, toFrequency: 764.16, durationMs: 130, atMs: 0, level: 0.95 },
      { frequency: 659.25, toFrequency: 593.33, durationMs: 220, atMs: 140, level: 0.8 },
    ],
  },
};

const CUES = {
  self_join: {
    voice: "tone",
    durationMs: 360,
    motif: "two rising tones",
    notes: [
      { frequency: 523.25, durationMs: 200, atMs: 0 },
      { frequency: 783.99, durationMs: 240, atMs: 120, level: 0.85 },
    ],
  },
  self_leave: {
    voice: "tone",
    durationMs: 220,
    motif: "three fast falling tones",
    notes: [
      { frequency: 783.99, durationMs: 80, atMs: 0, level: 0.9 },
      { frequency: 659.25, durationMs: 80, atMs: 60, level: 0.8 },
      { frequency: 523.25, durationMs: 90, atMs: 120, level: 0.7 },
    ],
  },
  user_join: {
    voice: "knock",
    durationMs: 150,
    motif: "two quick rising knocks",
    notes: [
      { frequency: 392.0, durationMs: 80, atMs: 0, level: 0.9 },
      { frequency: 523.25, durationMs: 90, atMs: 55, level: 0.7 },
    ],
  },
  user_leave: {
    voice: "tick",
    durationMs: 180,
    motif: "two falling ticks, wide gap",
    notes: [
      { frequency: 659.25, durationMs: 60, atMs: 0, level: 0.9 },
      { frequency: 440.0, durationMs: 70, atMs: 95, level: 0.8 },
    ],
  },
  mic_off: {
    voice: "knock",
    durationMs: 110,
    motif: "single low knock",
    notes: [{ frequency: 174.61, durationMs: 100, atMs: 0 }],
  },
  mic_on: {
    voice: "tone",
    durationMs: 120,
    motif: "single high tone",
    notes: [{ frequency: 1244.51, durationMs: 110, atMs: 0 }],
  },
  sound_off: {
    voice: "chirp",
    durationMs: 210,
    motif: "one falling glide",
    notes: [
      { frequency: 880.0, toFrequency: 330.0, durationMs: 200, atMs: 0 },
    ],
  },
  sound_on: {
    voice: "chirp",
    durationMs: 190,
    motif: "two rising glides",
    notes: [
      { frequency: 330.0, toFrequency: 523.25, durationMs: 90, atMs: 0, level: 0.9 },
      { frequency: 523.25, toFrequency: 783.99, durationMs: 100, atMs: 80, level: 0.85 },
    ],
  },
  stream_started: {
    voice: "knock",
    durationMs: 240,
    motif: "three rising knocks",
    notes: [
      { frequency: 261.63, durationMs: 110, atMs: 0, level: 0.9 },
      { frequency: 329.63, durationMs: 110, atMs: 60, level: 0.85 },
      { frequency: 392.0, durationMs: 110, atMs: 120, level: 0.8 },
    ],
  },
  self_stream_started: {
    voice: "chirp",
    durationMs: 240,
    motif: "three rising glides",
    notes: [
      { frequency: 523.25, toFrequency: 659.25, durationMs: 110, atMs: 0, level: 0.85 },
      { frequency: 659.25, toFrequency: 783.99, durationMs: 110, atMs: 70, level: 0.8 },
      { frequency: 783.99, toFrequency: 1046.5, durationMs: 90, atMs: 140, level: 0.75 },
    ],
  },
  self_stream_ended: {
    voice: "tone",
    durationMs: 240,
    motif: "two falling tones",
    notes: [
      { frequency: 1046.5, durationMs: 110, atMs: 0, level: 0.85 },
      { frequency: 659.25, durationMs: 130, atMs: 110, level: 0.9 },
    ],
  },
  stream_viewer_joined: {
    voice: "tick",
    durationMs: 110,
    motif: "double flat tick",
    notes: [
      { frequency: 1567.98, durationMs: 60, atMs: 0, level: 0.9 },
      { frequency: 1567.98, durationMs: 60, atMs: 50, level: 0.8 },
    ],
  },
  direct_message: {
    voice: "tone",
    durationMs: 280,
    motif: "three tones, up-down",
    notes: [
      { frequency: 987.77, durationMs: 130, atMs: 0, level: 0.85 },
      { frequency: 1318.51, durationMs: 120, atMs: 90, level: 0.8 },
      { frequency: 987.77, durationMs: 90, atMs: 190, level: 0.9 },
    ],
  },
  connection_lost: {
    voice: "knock",
    durationMs: 380,
    motif: "two slow falling knocks",
    notes: [
      { frequency: 196.0, durationMs: 180, atMs: 0, level: 0.95 },
      { frequency: 146.83, durationMs: 200, atMs: 150, level: 0.85 },
    ],
  },
  connection_restored: {
    voice: "knock",
    durationMs: 400,
    motif: "three slow rising knocks",
    notes: [
      { frequency: 146.83, durationMs: 150, atMs: 0, level: 0.85 },
      { frequency: 196.0, durationMs: 150, atMs: 130, level: 0.85 },
      { frequency: 293.66, durationMs: 140, atMs: 260, level: 0.75 },
    ],
  },
  ptt_down: {
    voice: "tick",
    durationMs: 40,
    motif: "single flat tick",
    notes: [{ frequency: 240.0, durationMs: 35, atMs: 0 }],
  },
  ptt_up: {
    voice: "chirp",
    durationMs: 55,
    motif: "single rising click",
    notes: [
      { frequency: 240.0, toFrequency: 380.0, durationMs: 50, atMs: 0 },
    ],
  },
  mention: MENTION_CANDIDATES.A,
};

mkdirSync(ROOT, { recursive: true });
for (const [name, spec] of Object.entries(CUES)) {
  const { pcm } = render(spec);
  writeFileSync(join(ROOT, `${name}.wav`), wav(pcm));
}

// The three candidates go next to the bank, outside the client bundle. They are
// byte-identical to the shipped cue for the chosen candidate (A today).
mkdirSync(CANDIDATE_ROOT, { recursive: true });
for (const [name, spec] of Object.entries(MENTION_CANDIDATES)) {
  const { pcm } = render(spec);
  writeFileSync(join(CANDIDATE_ROOT, `mention-${name}.wav`), wav(pcm));
}

// A short manifest kept next to the assets, so a reviewer can see what was
// generated without running the script.
const lines = Object.entries(CUES).map(([name, spec]) => {
  const notes = spec.notes
    .map((note) =>
      note.toFrequency
        ? `${note.frequency.toFixed(2)}→${note.toFrequency.toFixed(2)} Hz`
        : `${note.frequency.toFixed(2)} Hz`,
    )
    .join(", ");
  return `| \`${name}.wav\` | ${spec.voice} | ${spec.durationMs} ms | ${spec.motif} | ${notes} |`;
});
const voices = [...new Set(Object.values(CUES).map((spec) => spec.voice))];
writeFileSync(
  join(ROOT, "MANIFEST.md"),
  `# Event sound bank

Generated by \`tools/sounds/generate.mjs\`. One set of ${Object.keys(CUES).length} distinct
motifs (stage P34; the mention motif was replaced with its P40 "uh-oh" version):
every event differs from the others in at least two of
voice, rhythm, pitch contour and length. The voice crate's pairwise correlation
catches copies and rhythm-preserving inversions; transpositions are kept apart
by this motif table, not by that test. Voices: ${voices.join(", ")} (glides are
written as
\`from→to Hz\`).

| File | Voice | Length | Motif | Notes |
|---|---|---|---|---|
${lines.join("\n")}
`,
);

console.log(`wrote ${Object.keys(CUES).length} cues to ${ROOT}`);

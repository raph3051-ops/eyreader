// VoiceReader neural TTS worker (Piper / VITS models, fully offline after first load).
// Uses the same building blocks as @diffusionstudio/vits-web (piper_phonemize wasm + onnxruntime-web),
// but keeps the model session alive between sentences and accepts ANY Piper .onnx + .onnx.json,
// which is what lets a custom (cloned) voice play.
import { ENGINE } from './config.js';

let ort = null;
let createPiperPhonemize = null;
let session = null;
let sessionKey = null;
let config = null;
let phon = null;          // reusable phonemizer module
let phonResolve = null;   // resolver for the current phonemize call
let phonReuseOk = true;   // flips to false if the wasm cannot run main() twice
let wasmBinary = null;
let dataBinary = null;

async function fetchBuf(url) {
  const r = await fetch(url);
  if (!r.ok && r.type !== 'opaque') throw new Error('Fetch failed ' + r.status + ' ' + url);
  return r.arrayBuffer();
}

async function loadLibs() {
  if (!ort) {
    ort = await import(ENGINE.ORT_ESM);
    ort.env.wasm.wasmPaths = ENGINE.ORT_WASM_BASE;
    ort.env.wasm.numThreads = 1; // GitHub Pages is not cross-origin isolated -> no threads
    ort.env.wasm.proxy = false;
  }
  if (!createPiperPhonemize) {
    const m = await import(ENGINE.PIPER_JS);
    createPiperPhonemize = m.createPiperPhonemize;
  }
  if (!wasmBinary) wasmBinary = await fetchBuf(ENGINE.PIPER_WASM);
  if (!dataBinary) dataBinary = await fetchBuf(ENGINE.PIPER_DATA);
}

async function newPhonemizer() {
  return createPiperPhonemize({
    wasmBinary: wasmBinary,
    getPreloadedPackage: () => dataBinary,
    print: (line) => {
      if (phonResolve) {
        try { const ids = JSON.parse(line).phoneme_ids; const r = phonResolve; phonResolve = null; r(ids); } catch (e) { /* ignore non-json */ }
      }
    },
    printErr: (l) => { /* espeak warnings are noisy; ignore */ },
    locateFile: (f) => f.endsWith('.wasm') ? ENGINE.PIPER_WASM : f.endsWith('.data') ? ENGINE.PIPER_DATA : f,
    noInitialRun: true,
  });
}

async function phonemize(text, voice) {
  const run = (mod) => new Promise((resolve, reject) => {
    let done = false;
    phonResolve = (ids) => { done = true; resolve(ids); };
    try {
      mod.callMain(['-l', voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
    } catch (e) {
      // emscripten may throw ExitStatus(0) on a normal exit; output was already printed
      if (!done && !(e && (e.name === 'ExitStatus' || e.status === 0))) { phonResolve = null; reject(e); return; }
    }
    if (!done) { phonResolve = null; reject(new Error('no phonemes returned')); }
  });
  if (phonReuseOk) {
    try {
      if (!phon) phon = await newPhonemizer();
      return await run(phon);
    } catch (e) {
      phonReuseOk = false; phon = null;
    }
  }
  return run(await newPhonemizer());
}

function pcm2wav(f32, sampleRate) {
  const n = f32.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) { let s = f32[i]; s = s > 1 ? 1 : s < -1 ? -1 : s; v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return buf;
}

async function loadVoice(key, modelBuf, cfg) {
  await loadLibs();
  if (sessionKey === key && session) return;
  if (session) { try { await session.release(); } catch (e) {} session = null; }
  if (!cfg || !cfg.audio || !cfg.espeak) throw new Error('This .onnx.json does not look like a Piper voice config.');
  session = await ort.InferenceSession.create(new Uint8Array(modelBuf), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  config = cfg; sessionKey = key;
}

async function synth(text) {
  if (!session) throw new Error('No voice loaded');
  const ids = await phonemize(text, config.espeak.voice || 'en-us');
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3]),
  };
  if (config.num_speakers > 1 || (config.speaker_id_map && Object.keys(config.speaker_id_map).length)) {
    feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  }
  const out = await session.run(feeds);
  const data = (out.output || out[Object.keys(out)[0]]).data;
  return pcm2wav(data, config.audio.sample_rate || 22050);
}

self.onmessage = async (ev) => {
  const { id, type } = ev.data;
  try {
    if (type === 'warm') { await loadLibs(); self.postMessage({ id, ok: true }); }
    else if (type === 'load') { await loadVoice(ev.data.key, ev.data.model, ev.data.config); self.postMessage({ id, ok: true }); }
    else if (type === 'synth') {
      const t0 = performance.now();
      const wav = await synth(ev.data.text);
      self.postMessage({ id, ok: true, wav, ms: Math.round(performance.now() - t0), reuse: phonReuseOk }, [wav]);
    }
    else if (type === 'unload') { if (session) { try { await session.release(); } catch (e) {} } session = null; sessionKey = null; self.postMessage({ id, ok: true }); }
  } catch (e) {
    self.postMessage({ id, ok: false, error: String((e && e.message) || e) });
  }
};

import initialize from '/speech/espeak-ng.js';
import * as ort from '/speech/ort.wasm.min.mjs';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('/speech/', self.location.href).href;
const modelUrl = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx';
let model;

async function asset(url) {
  const cache = await self.caches?.open('sherlock-piper-v1').catch(() => null);
  const saved = await cache?.match(url);
  if (saved) return saved;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Modelo de voz indisponível.');
  await cache?.put(url, response.clone()).catch(() => {});
  return response;
}

async function load() {
  const [engine, config, weights] = await Promise.all([
    initialize(),
    asset(modelUrl + '.json').then((response) => response.json()),
    asset(modelUrl).then((response) => response.arrayBuffer()),
  ]);
  const phonemizer = new engine.eSpeakNGWorker();
  phonemizer.set_voice(config.espeak.voice, config.espeak.voice);
  const session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'] });
  return { engine, phonemizer, config, session };
}

// Piper expects IPA symbols interleaved with padding, including after the start token.
function encode(text, { engine, phonemizer, config }) {
  const map = config.phoneme_id_map;
  const ids = [...map['^'], ...map._];
  const decoder = new TextDecoder();
  for (const part of text.split(/([,;:.!?])/u)) {
    if (!part.trim()) continue;
    let ipa = part;
    if (!/^[,;:.!?]$/u.test(part)) {
      const { ptr } = phonemizer.convert_to_phonemes(part.trim(), true);
      const bytes = engine.HEAPU8;
      ipa = decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr))).replaceAll('_', '').replaceAll('|', ',');
    }
    for (const symbol of ipa.normalize('NFD')) {
      if (map[symbol]) ids.push(...map[symbol], ...map._);
    }
  }
  ids.push(...map.$);
  return BigInt64Array.from(ids, BigInt);
}

self.onmessage = async ({ data }) => {
  try {
    model ??= await load();
    const input = encode(data, model);
    const { noise_scale, length_scale, noise_w } = model.config.inference;
    const { output } = await model.session.run({
      input: new ort.Tensor('int64', input, [1, input.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(input.length)), [1]),
      scales: new ort.Tensor('float32', Float32Array.of(noise_scale, length_scale, noise_w), [3]),
    });
    const pcm = output.data.slice();
    let peak = 0.01;
    for (const value of pcm) peak = Math.max(peak, Math.abs(value));
    for (let i = 0; i < pcm.length; i++) pcm[i] *= 0.9 / peak;
    self.postMessage({ pcm, rate: model.config.audio.sample_rate }, [pcm.buffer]);
  } catch (error) {
    console.error('Falha na voz neural:', error.message);
    self.postMessage({ error: true });
  }
};

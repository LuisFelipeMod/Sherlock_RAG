import initialize from '/speech/espeak-ng.js';
import * as ort from '/speech/ort.wasm.min.mjs';
import { configureWasm } from './speech-runtime.js';

configureWasm(ort.env.wasm);
const faberUrl = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx';
const kokoroUrl = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/';
const decoder = new TextDecoder();
let engine;
let model;

async function asset(url, cacheName) {
  const cache = await self.caches?.open(cacheName).catch(() => null);
  const saved = await cache?.match(url);
  if (saved) return saved;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Modelo de voz indisponível.');
  await cache?.put(url, response.clone()).catch(() => {});
  return response;
}

async function loadFaber() {
  const [runtime, config, weights] = await Promise.all([
    engine,
    asset(faberUrl + '.json', 'sherlock-piper-v1').then((response) => response.json()),
    asset(faberUrl, 'sherlock-piper-v1').then((response) => response.arrayBuffer()),
  ]);
  const phonemizer = new runtime.eSpeakNGWorker();
  phonemizer.set_voice(config.espeak.voice, config.espeak.voice);
  const session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'] });
  return { runtime, phonemizer, config, session, rate: config.audio.sample_rate, synthesize: synthesizeFaber };
}

function phonemes(part, { runtime, phonemizer }) {
  const { ptr } = phonemizer.convert_to_phonemes(part.trim(), true);
  const bytes = runtime.HEAPU8;
  return decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr))).replaceAll('_', '');
}

// Piper expects IPA symbols interleaved with padding, including after the start token.
async function synthesizeFaber(text, speed, voice) {
  const { session, config } = voice;
  const map = config.phoneme_id_map;
  const ids = [...map['^'], ...map._];
  for (const part of text.split(/([,;:.!?])/u)) {
    if (!part.trim()) continue;
    const ipa = /^[,;:.!?]$/u.test(part) ? part : phonemes(part, voice).replaceAll('|', ',');
    for (const symbol of ipa.normalize('NFD')) {
      if (map[symbol]) ids.push(...map[symbol], ...map._);
    }
  }
  ids.push(...map.$);
  const { noise_scale, length_scale, noise_w } = config.inference;
  const { output } = await session.run({
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
    scales: new ort.Tensor('float32', Float32Array.of(noise_scale, length_scale / speed, noise_w), [3]),
  });
  return output.data;
}

async function loadKokoro(voice) {
  const get = (path) => asset(kokoroUrl + path, 'sherlock-kokoro-v1');
  const [runtime, tokenizer, weights, style] = await Promise.all([
    engine,
    get('tokenizer.json').then((response) => response.json()),
    get('onnx/model_quantized.onnx').then((response) => response.arrayBuffer()),
    get(voice === 'alex' ? 'voices/pm_alex.bin' : 'voices/pm_santa.bin').then((response) => response.arrayBuffer()),
  ]);
  const phonemizer = new runtime.eSpeakNGWorker();
  phonemizer.set_voice('pt-br', 'pt-br');
  const session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'] });
  return {
    runtime, phonemizer, session, vocab: tokenizer.model.vocab, styles: new Float32Array(style),
    rate: 24000, synthesize: synthesizeSanta,
  };
}

async function synthesizeSanta(text, speed, voice) {
  const { vocab, styles, session } = voice;
  const ipa = text.split(/([,;:.!?…])/u).map((part) => {
    if (/^[,;:.!?…]$/u.test(part) || !part.trim()) return part;
    return phonemes(part, voice).replace(/\s*\|\s*/gu, ', ');
  }).join(' ').replace(/\s+([,;:.!?…])/gu, '$1').trim().normalize('NFD');
  const tokens = [...ipa].filter((symbol) => Object.hasOwn(vocab, symbol)).map((symbol) => vocab[symbol]);
  const ids = BigInt64Array.from([vocab.$, ...tokens, vocab.$], BigInt);
  // Kokoro stores a 256-value style vector for each input length.
  const offset = Math.min(tokens.length, styles.length / 256 - 1) * 256;
  const { waveform } = await session.run({
    input_ids: new ort.Tensor('int64', ids, [1, ids.length]),
    style: new ort.Tensor('float32', styles.slice(offset, offset + 256), [1, 256]),
    speed: new ort.Tensor('float32', Float32Array.of(speed), [1]),
  });
  return waveform.data;
}

self.onmessage = async ({ data: { text, speed, voice } }) => {
  try {
    engine ??= initialize();
    model ??= await (voice === 'santa' || voice === 'alex' ? loadKokoro(voice) : loadFaber());
    const pcm = (await model.synthesize(text, speed, model)).slice();
    let peak = 0.01;
    for (const value of pcm) peak = Math.max(peak, Math.abs(value));
    for (let i = 0; i < pcm.length; i++) pcm[i] *= 0.9 / peak;
    self.postMessage({ pcm, rate: model.rate }, [pcm.buffer]);
  } catch (error) {
    console.error('Falha na voz neural:', error.message);
    self.postMessage({ error: true });
  }
};

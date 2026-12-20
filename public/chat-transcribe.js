import { env, pipeline } from '/speech/transformers.min.js';
import { configureWasm } from './speech-runtime.js';

env.allowLocalModels = false;
configureWasm(env.backends.onnx.wasm);

let recognizer;
self.onmessage = async ({ data }) => {
  try {
    recognizer ??= await pipeline('automatic-speech-recognition', 'Xenova/whisper-small', {
      device: 'wasm', dtype: 'q8',
      progress_callback(event) {
        if (event.status === 'progress' && event.file.endsWith('.onnx') && event.loaded > 0) {
          self.postMessage({ file: event.file, loaded: event.loaded });
        }
      },
    });
    self.postMessage({ ready: true });
    const { text } = await recognizer(data, {
      language: 'portuguese', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5,
    });
    self.postMessage({ transcript: text.trim() });
  } catch (error) {
    console.error('Falha no reconhecimento local:', error.name, error.message);
    self.postMessage({ error: recognizer
      ? 'Não foi possível transcrever o áudio neste dispositivo.'
      : 'Falha ao carregar o modelo de voz. Confira a conexão e tente novamente.' });
  }
};

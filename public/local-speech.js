let worker;

export async function transcribeLocally(blob, signal, onStatus) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await blob.arrayBuffer()).catch(() => {
    throw new Error('O navegador não conseguiu abrir o áudio. Tente um arquivo WAV ou MP3.');
  });
  signal.throwIfAborted();
  if (buffer.duration > 300) throw new Error('Envie até 5 minutos de áudio para transcrição no dispositivo.');
  const samples = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const values = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] += values[i] / buffer.numberOfChannels;
  }
  if (!samples.some((sample) => Math.abs(sample) > 0.001)) throw new Error('O áudio está silencioso.');

  return new Promise((resolve, reject) => {
    worker ??= new Worker('/chat-transcribe.js', { type: 'module' });
    function finish(error, transcript) {
      signal.removeEventListener('abort', cancel);
      worker.onmessage = worker.onerror = null;
      if (error) {
        worker.terminate();
        worker = undefined;
        reject(error);
      } else {
        resolve(transcript);
      }
    }
    const cancel = () => finish(signal.reason);
    const downloads = new Map();
    let displayed = 0;
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = () => finish(new Error('Falha ao iniciar o reconhecimento de voz neste navegador.'));
    worker.onmessage = ({ data }) => {
      if (data.file) {
        downloads.set(data.file, data.loaded);
        const total = [...downloads.values()].reduce((sum, bytes) => sum + bytes, 0);
        const megabytes = Math.floor(total / 1_000_000);
        if (megabytes > displayed) onStatus(`Carregando o modelo de voz… ${megabytes} MB`);
        displayed = megabytes;
      } else if (data.ready) onStatus('Transcrevendo neste dispositivo…');
      else if (data.error) finish(new Error(data.error));
      else finish(null, data.transcript);
    };
    worker.postMessage(samples, [samples.buffer]);
  });
}

import { transcribeLocally } from './local-speech.js';
import { createPlayback } from './chat-playback.js';

const types = {
  flac: 'audio/flac', mp3: 'audio/mpeg', mpeg: 'audio/mpeg', mpga: 'audio/mpeg',
  m4a: 'audio/mp4', mp4: 'video/mp4', ogg: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm',
};
const maxBytes = 10 * 1024 * 1024;
const commandPattern = /^(?:ei[,\s]+|ol[áa][,\s]+)?sherlock\b[\s,.:;!?–—-]*(.*)$/isu;

export function createChatVoice({ request, canSend, sendMessage, controlsChanged, usesPlan }) {
  const fileButton = document.getElementById('chat-audio-file');
  const fileInput = document.getElementById('chat-audio-input');
  const recordButton = document.getElementById('chat-record');
  const listenButton = document.getElementById('chat-listen');
  const status = document.getElementById('chat-voice-status');
  const meter = document.getElementById('voice-meter');
  const label = document.getElementById('voice-label');
  const cancel = document.getElementById('chat-voice-cancel');
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  const canRecord = window.MediaRecorder && navigator.mediaDevices?.getUserMedia;
  let apiAvailable = false;
  let upload;
  let recording;
  let listening;

  function indicate(state, text) {
    meter.dataset.state = state;
    if (label.textContent !== text) label.textContent = text;
  }

  function monitor(session) {
    if (!window.AudioContext) return;
    try {
      const context = new AudioContext();
      session.context = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(session.stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      function draw() {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 8);
        meter.style.setProperty('--level', level.toFixed(2));
        session.frame = requestAnimationFrame(draw);
      }
      draw();
    } catch {
      // Recording remains available if the audio analyser is unavailable.
    }
  }

  function update() {
    const ready = canSend() && !upload;
    cancel.hidden = !recording && !upload && !listening?.replying;
    cancel.textContent = listening?.replying ? 'Parar fala' : 'Cancelar';
    if (upload) indicate('processing', 'Transcrevendo…');
    else if (recording?.recorder?.state === 'recording') indicate('recording', 'Gravando');
    else if (recording) indicate('waiting', 'Preparando áudio…');
    else if (!listening) indicate('off', 'Microfone desligado');
    fileButton.disabled = !ready || Boolean(recording || listening);
    fileButton.title = usesPlan() || !apiAvailable ? 'Transcrever neste dispositivo com Whisper'
      : 'Enviar um arquivo de até 10 MB para transcrição na OpenAI';
    recordButton.disabled = recording ? !recording.recorder || recording.recorder.state === 'inactive'
      : !ready || !canRecord || Boolean(listening);
    recordButton.textContent = recording?.recorder?.state === 'recording' ? 'Enviar gravação' : 'Gravar áudio';
    listenButton.disabled = !listening && (!ready || !Recognition || Boolean(recording));
    listenButton.setAttribute('aria-pressed', String(Boolean(listening)));
    listenButton.title = Recognition
      ? 'Usa o reconhecimento de voz do navegador, que pode enviar o áudio ao seu serviço de voz'
      : 'Reconhecimento de voz indisponível neste navegador';
  }

  function releaseRecording(session) {
    clearTimeout(session.timer);
    if (session.context) {
      cancelAnimationFrame(session.frame);
      void session.context.close();
      session.context = undefined;
      meter.style.removeProperty('--level');
    }
    if (session.recorder?.state === 'recording') session.recorder.stop();
    session.stream?.getTracks().forEach((track) => track.stop());
  }

  function stopListening(message = '') {
    if (!listening) return;
    const session = listening;
    listening = undefined;
    clearTimeout(session.timer);
    session.playback.close();
    session.recognition?.abort();
    status.textContent = message;
    update();
  }

  function stop() {
    stopListening();
    upload?.abort();
    upload = undefined;
    if (recording) {
      const session = recording;
      recording = undefined;
      releaseRecording(session);
    }
    status.textContent = '';
    update();
  }

  async function transcribe(blob, type) {
    if (!canSend() || upload) return;
    if (!type || !blob.size || blob.size > maxBytes) {
      status.textContent = 'Use um áudio de até 10 MB em FLAC, MP3, MP4, M4A, OGG, WAV ou WebM.';
      return;
    }
    const controller = new AbortController();
    upload = controller;
    const local = usesPlan() || !apiAvailable;
    status.textContent = local
      ? 'Carregando o Whisper no dispositivo. O primeiro uso requer o download do modelo…'
      : 'Transcrevendo áudio com a OpenAI…';
    controlsChanged();
    try {
      let transcript;
      if (local) {
        transcript = await transcribeLocally(blob, controller.signal, (message) => {
          status.textContent = message;
        });
      } else {
        const response = await request('/chat/audio', {
          method: 'POST', body: blob, headers: { 'Content-Type': type }, signal: controller.signal,
        });
        ({ transcript } = await response.json());
      }
      if (upload !== controller) return;
      if (!transcript || /^\[.*\]$/u.test(transcript)) throw new Error('Nenhuma fala identificada no áudio.');
      if (transcript.length > 4000) throw new Error('A transcrição ultrapassa 4.000 caracteres. Envie um áudio mais curto.');
      upload = undefined;
      status.textContent = '';
      void sendMessage(transcript);
    } catch (error) {
      if (upload === controller) {
        upload = undefined;
        status.textContent = error.message;
      }
    } finally {
      controlsChanged();
    }
  }

  fileButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (file && !fileButton.disabled) void transcribe(file, types[file.name.split('.').pop().toLowerCase()]);
  });

  recordButton.addEventListener('click', async () => {
    if (recording?.recorder?.state === 'recording') {
      recording.recorder.stop();
      update();
      return;
    }
    const session = {};
    recording = session;
    status.textContent = 'Aguardando acesso ao microfone…';
    controlsChanged();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recording !== session) {
        releaseRecording(session);
        return;
      }
      const type = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (!type) throw new Error('Formato de gravação indisponível.');
      const recorder = new MediaRecorder(session.stream, { mimeType: type });
      session.recorder = recorder;
      const chunks = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (recording !== session) return;
        stop();
        status.textContent = 'A gravação falhou. Tente novamente.';
        controlsChanged();
      };
      recorder.onstop = () => {
        releaseRecording(session);
        if (recording !== session) return;
        recording = undefined;
        void transcribe(new Blob(chunks, { type }), type);
        controlsChanged();
      };
      recorder.start();
      monitor(session);
      session.timer = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 120_000);
      status.textContent = 'Gravando. Clique em “Enviar gravação” quando terminar. Limite de 2 minutos.';
    } catch {
      releaseRecording(session);
      if (recording !== session) return;
      recording = undefined;
      status.textContent = 'Não foi possível gravar. Verifique as permissões do microfone e o suporte do navegador.';
    }
    controlsChanged();
  });

  const hint = 'Escuta ativa. Diga “Sherlock” seguido do pedido. O navegador pode enviar o áudio ao serviço de voz.';

  function resumeListening(session, message = hint) {
    if (listening !== session) return;
    session.replying = false;
    status.textContent = message;
    indicate('waiting', 'Retomando escuta…');
    session.timer = setTimeout(() => listen(session), 350);
    update();
  }

  function reply(answer) {
    const session = listening;
    if (!session) return;
    clearTimeout(session.timer);
    session.replying = true;
    const previous = session.recognition;
    session.recognition = undefined;
    previous?.abort();
    indicate('waiting', 'Preparando voz…');
    status.textContent = 'Microfone pausado durante a resposta.';
    update();
    session.playback.read(answer, (message) => resumeListening(session, message));
  }

  function listen(session) {
    if (session !== listening || session.replying) return;
    const recognition = new Recognition();
    session.recognition = recognition;
    const active = () => listening === session && session.recognition === recognition;
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = false;
    function start() {
      try {
        session.started = Date.now();
        indicate('waiting', 'Iniciando escuta…');
        recognition.start();
      } catch {
        stopListening('Não foi possível iniciar a escuta ativa.');
      }
    }
    recognition.onaudiostart = recognition.onspeechend = () => {
      if (active()) indicate('listening', 'Ouvindo');
    };
    recognition.onspeechstart = () => {
      if (active()) indicate('speaking', 'Voz detectada');
    };
    recognition.onaudioend = () => {
      if (active()) indicate('waiting', 'Retomando escuta…');
    };
    recognition.onresult = (event) => {
      if (!active()) return;
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index];
        if (!result.isFinal) continue;
        const match = result[0].transcript.trim().match(commandPattern);
        if (!match) continue;
        const command = match[1].trim();
        if (!command) status.textContent = 'Diga “Sherlock” e o pedido na mesma frase.';
        else if (command.length > 4000) status.textContent = 'Faça um pedido mais curto.';
        else if (!canSend()) status.textContent = 'Aguarde a resposta e repita o pedido.';
        else {
          status.textContent = hint;
          void sendMessage(command);
        }
      }
    };
    recognition.onerror = ({ error }) => {
      if (!active() || error === 'no-speech') return;
      stopListening(['not-allowed', 'service-not-allowed'].includes(error)
        ? 'A escuta ativa precisa de permissão para usar o microfone e o serviço de voz do navegador.'
        : 'O reconhecimento de voz foi interrompido. Ative a escuta novamente.');
    };
    recognition.onend = () => {
      if (!active()) return;
      session.shortRuns = Date.now() - session.started < 1500 ? session.shortRuns + 1 : 0;
      if (session.shortRuns >= 3) stopListening('O navegador encerrou a escuta ativa. Ative-a novamente.');
      else session.timer = setTimeout(start, 300);
    };
    start();
  }

  listenButton.addEventListener('click', () => {
    if (listening) {
      stopListening('Escuta ativa desativada.');
      return;
    }
    listening = { shortRuns: 0, playback: createPlayback(meter, indicate) };
    status.textContent = hint;
    listen(listening);
    update();
  });

  cancel.addEventListener('click', () => {
    if (listening?.replying) {
      listening.playback.close();
      resumeListening(listening);
      return;
    }
    stop();
    controlsChanged();
  });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', controlsChanged);
  return {
    update, stop, reply,
    get busy() { return Boolean(upload || recording); },
    setApiAvailable(value) {
      apiAvailable = value;
      update();
    },
  };
}

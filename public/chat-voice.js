import { transcribeLocally } from './local-speech.js';
import { createPlayback } from './chat-playback.js';

const types = {
  flac: 'audio/flac', mp3: 'audio/mpeg', mpeg: 'audio/mpeg', mpga: 'audio/mpeg',
  m4a: 'audio/mp4', mp4: 'video/mp4', ogg: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm',
};
const maxBytes = 10 * 1024 * 1024;
const maxContextLength = 48_000;
const speedKey = 'sherlock.voiceSpeed';
const commandPattern = /^(?:(?:ei|oi|ol[áa]|e aí)[,\s]+)?sherlock\b[\s,.:;!?–—-]*(.*)$/isu;

export function createChatVoice({ request, canSend, sendMessage, controlsChanged, usesPlan }) {
  const fileButton = document.getElementById('chat-audio-file');
  const fileInput = document.getElementById('chat-audio-input');
  const recordButton = document.getElementById('chat-record');
  const listenButton = document.getElementById('chat-listen');
  const microphone = document.getElementById('chat-microphone');
  const activeListeningButton = document.getElementById('chat-active-listening');
  const speedControl = document.getElementById('chat-voice-speed-control');
  const speed = document.getElementById('chat-voice-speed');
  const voiceChoice = document.getElementById('chat-voice-choice');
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

  function preference(key) {
    try { return window.localStorage.getItem(key); }
    catch { return null; }
  }

  function remember(key, value) {
    try { window.localStorage.setItem(key, value); }
    catch { /* Keep the choice for this tab. */ }
  }

  const choiceKey = 'sherlock.voiceChoice';
  let selectedVoice = preference(choiceKey) || 'faber';

  function syncVoiceChoice() {
    voiceChoice.value = ['santa', 'alex'].includes(selectedVoice) ? selectedVoice : 'faber';
    const saved = preference(speedKey);
    speed.value = Array.from(speed.options).some((option) => option.value === saved) ? saved : '1';
  }

  syncVoiceChoice();
  speed.addEventListener('change', () => remember(speedKey, speed.value));
  voiceChoice.addEventListener('change', () => {
    selectedVoice = voiceChoice.value;
    remember(choiceKey, selectedVoice);
    syncVoiceChoice();
    if (listening) {
      listening.playback.close();
      listening.playback.preload();
      showHint(listening);
    }
  });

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
    microphone.hidden = !listening;
    microphone.disabled = Boolean(listening?.replying);
    const accepting = Boolean(listening?.accepting);
    microphone.setAttribute('aria-pressed', String(accepting));
    const microphoneLabel = accepting ? 'Encerrar comando por voz' : 'Ativar comando por voz';
    microphone.setAttribute('aria-label', microphoneLabel);
    microphone.title = microphoneLabel;
    activeListeningButton.hidden = !listening;
    speedControl.hidden = !listening;
    voiceChoice.disabled = Boolean(listening?.replying);
    activeListeningButton.setAttribute('aria-pressed', String(Boolean(listening?.activeListening)));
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
    clearTimeout(session.wakeTimer);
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

  function showHint(session) {
    const hint = session.accepting
      ? 'Faça seu pedido ou clique no microfone para encerrar.'
      : session.activeListening
        ? 'Escuta Ativa ligada. As falas reconhecidas viram contexto para quando você chamar “Sherlock”. O navegador pode usar um serviço de voz.'
        : 'Diga “Sherlock” ou clique no microfone para fazer um pedido. O navegador pode usar um serviço de voz.';
    status.textContent = hint;
  }

  function pauseRecognition(session) {
    clearTimeout(session.timer);
    const recognition = session.recognition;
    session.recognition = undefined;
    recognition?.abort();
  }

  function resumeListening(session, message) {
    if (listening !== session) return;
    session.replying = false;
    if (message) status.textContent = message;
    else showHint(session);
    indicate('waiting', 'Retomando escuta…');
    session.timer = setTimeout(() => listen(session), 350);
    update();
  }

  function reply(answer, session) {
    if (!session || listening !== session) return;
    clearTimeout(session.wakeTimer);
    session.wakeTimer = undefined;
    session.replying = true;
    session.accepting = false;
    pauseRecognition(session);
    indicate('waiting', 'Preparando voz…');
    status.textContent = 'Microfone pausado durante a resposta.';
    update();
    const playback = session.playback.begin((message) => resumeListening(session, message));
    playback.append(answer);
    playback.finish();
  }

  function rememberSpeech(session, text) {
    const combined = session.transcript ? session.transcript + '\n' + text : text;
    session.transcript = combined.slice(-maxContextLength);
  }

  function handleSpeech(session, text) {
    if (!text) return;
    const match = text.match(commandPattern);
    if (!match && !session.accepting) {
      if (session.activeListening) rememberSpeech(session, text);
      return;
    }

    const command = match ? match[1].trim() : text;
    session.accepting = true;
    clearTimeout(session.wakeTimer);
    session.wakeTimer = undefined;
    if (!canSend()) {
      status.textContent = 'Aguarde a resposta e repita o pedido.';
    } else if (!command) {
      status.textContent = 'Sherlock ouviu seu chamado. Faça a pergunta.';
      session.wakeTimer = setTimeout(() => {
        session.wakeTimer = undefined;
        session.accepting = false;
        update();
        if (listening === session && canSend()) reply('Estou ouvindo. Como posso ajudar?', session);
      }, 6000);
    } else if (command.length > 4000) {
      status.textContent = 'Faça um pedido mais curto.';
    } else {
      session.accepting = false;
      showHint(session);
      void sendMessage(command, { voiceSession: session, listeningContext: session.transcript });
    }
    if (command && session.activeListening) rememberSpeech(session, text);
    update();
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
        stopListening('Não foi possível iniciar o chat por voz.');
      }
    }
    recognition.onaudiostart = recognition.onspeechend = () => {
      if (active()) indicate('listening', session.activeListening ? 'Escuta Ativa ligada' : 'Ouvindo');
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
        handleSpeech(session, result[0].transcript.trim());
      }
    };
    recognition.onerror = ({ error }) => {
      if (!active() || error === 'no-speech') return;
      stopListening(['not-allowed', 'service-not-allowed'].includes(error)
        ? 'O chat por voz precisa de permissão para usar o microfone e o serviço de voz do navegador.'
        : 'O reconhecimento de voz foi interrompido. Ative a escuta novamente.');
    };
    recognition.onend = () => {
      if (!active()) return;
      session.shortRuns = Date.now() - session.started < 1500 ? session.shortRuns + 1 : 0;
      if (session.shortRuns >= 3) stopListening('O navegador encerrou o chat por voz. Ative-o novamente.');
      else session.timer = setTimeout(start, 300);
    };
    start();
  }

  listenButton.addEventListener('click', () => {
    if (listening) {
      stopListening('Chat por voz desligado.');
      return;
    }
    const playback = createPlayback(meter, indicate, {
      getSpeed: () => Number(speed.value),
      getVoice: () => voiceChoice.value,
    });
    listening = { shortRuns: 0, activeListening: false, transcript: '', playback };
    listening.playback.preload();
    showHint(listening);
    listen(listening);
    update();
  });

  microphone.addEventListener('click', () => {
    const session = listening;
    if (!session || session.replying) return;
    session.accepting = !session.accepting;
    clearTimeout(session.wakeTimer);
    session.wakeTimer = undefined;
    showHint(session);
    update();
  });

  activeListeningButton.addEventListener('click', () => {
    if (!listening) return;
    listening.activeListening = !listening.activeListening;
    listening.transcript = '';
    clearTimeout(listening.wakeTimer);
    listening.wakeTimer = undefined;
    listening.accepting = false;
    showHint(listening);
    if (!listening.replying) {
      const session = listening;
      pauseRecognition(session);
      session.shortRuns = 0;
      session.timer = setTimeout(() => listen(session), 350);
      indicate('waiting', 'Retomando escuta…');
    }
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
    setAudioOptions({ enabled }) {
      apiAvailable = Boolean(enabled);
      syncVoiceChoice();
      update();
    },
  };
}

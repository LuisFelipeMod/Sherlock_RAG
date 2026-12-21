import { nextSpeechPart } from './speech-text.js';

export function createPlayback(meter, indicate, { getSpeed, getVoice }) {
  let context;
  let worker;
  let active;
  let synthesizing;
  let source;
  let frame;

  function stopAudio() {
    cancelAnimationFrame(frame);
    if (source) {
      source.onended = null;
      source.stop();
      source = undefined;
    }
    meter.style.removeProperty('--level');
  }

  function close() {
    active = undefined;
    stopAudio();
    worker?.terminate();
    worker = undefined;
    synthesizing = undefined;
    void context?.close();
    context = undefined;
  }

  function fail(message = 'Voz neural indisponível. Confira a conexão. A resposta está no chat.') {
    const turn = active;
    close();
    turn?.done(message);
  }

  function preload() {
    try {
      context ??= new AudioContext();
      const audio = context;
      void audio.resume().catch(() => { if (context === audio) fail(); });
      if (worker) return;
      const current = new Worker('/chat-synthesize.js', { type: 'module' });
      worker = current;
      current.onerror = () => { if (worker === current) fail(); };
      current.onmessage = ({ data }) => {
        if (worker !== current) return;
        const turn = synthesizing;
        synthesizing = undefined;
        if (data.error || !data.pcm?.length) return fail();
        if (turn && turn === active) turn.queued = { ...data, pauseMs: turn.pauseMs };
        pump();
      };
    } catch {
      fail();
    }
  }

  function play({ pcm, rate, pauseMs }) {
    const buffer = context.createBuffer(1, pcm.length, rate);
    buffer.copyToChannel(pcm, 0);
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const turn = active;
    const start = Math.max(context.currentTime, turn.nextStart);
    source.onended = () => {
      source = undefined;
      turn.nextStart = start + buffer.duration + pauseMs / 1000;
      cancelAnimationFrame(frame);
      meter.style.removeProperty('--level');
      pump();
    };
    source.start(start);
    indicate('reply', 'Sherlock falando');
    function draw() {
      const offset = Math.max(0, Math.floor((context.currentTime - start) * rate));
      let energy = 0;
      for (const sample of pcm.subarray(offset, offset + 512)) energy += sample * sample;
      meter.style.setProperty('--level', Math.min(1, Math.sqrt(energy / 512) * 6));
      frame = requestAnimationFrame(draw);
    }
    draw();
  }

  // Keep at most one phrase ahead. An in-flight result belongs to its original turn,
  // even if the user has interrupted that answer and started another one.
  function pump() {
    const turn = active;
    if (!turn) return;
    try {
      if (!source && turn.queued) {
        play(turn.queued);
        turn.queued = undefined;
      }
      if (!turn.queued && !synthesizing && turn.parts.length) {
        synthesizing = turn;
        const { text, pauseMs } = turn.parts.shift();
        turn.pauseMs = pauseMs;
        const input = { text, speed: getSpeed() };
        worker.postMessage({ ...input, voice: getVoice() });
      }
      if (source) return;
      if (turn.finished && !turn.parts.length && synthesizing !== turn) {
        active = undefined;
        turn.done();
      } else {
        indicate('waiting', 'Preparando voz…');
      }
    } catch {
      fail();
    }
  }

  function begin(done) {
    stopAudio();
    const turn = { done, parts: [], finished: false, nextStart: 0 };
    active = turn;
    preload();
    let pending = '';
    function consume() {
      while (pending) {
        const part = nextSpeechPart(pending, turn.finished);
        if (!part) break;
        pending = pending.slice(part.consumed).trimStart();
        if (/[\p{L}\p{N}]/u.test(part.text)) turn.parts.push(part);
      }
      pump();
    }

    return {
      append(delta) {
        if (active !== turn || turn.finished) return;
        pending += delta;
        consume();
      },
      finish() {
        if (active !== turn || turn.finished) return;
        turn.finished = true;
        consume();
      },
      cancel() {
        if (active !== turn) return;
        active = undefined;
        stopAudio();
      },
    };
  }

  return { preload, begin, close };
}

function spokenText(part) {
  return part
    .replace(/!?(?:\[([^\]]+)\])\([^)]+\)/gu, '$1')
    .replace(/https?:\/\/\S+/giu, '')
    .replace(/^\s*(?:[#>]+|[-+*]|\d+[.)])\s+/u, '')
    .replace(/[*_`~|]/gu, ' ')
    .replace(/\s+([,.:;!?])/gu, '$1')
    .replace(/\s+/gu, ' ').trim();
}

// Wait for a complete sentence, but bound Piper's work on long unpunctuated text.
function nextBoundary(text, finished) {
  for (const match of text.matchAll(/\n|[.!?…]+["”’*)\]]*(?=\s|$)/gu)) {
    const end = match.index + match[0].length;
    if (end > 190) break;
    const prefix = text.slice(0, end);
    if (match[0] === '.') {
      if (/(?:^|\s)(?:sr|sra|dr|dra|prof|ex|pág|[a-z])\.$/iu.test(prefix)) continue;
      if (/^\s*\d+\.$/u.test(prefix) || (end === text.length && /\d\.$/u.test(prefix))) continue;
    }
    return end;
  }
  if (text.length <= 190) return finished ? text.length : 0;
  const space = text.lastIndexOf(' ', 190);
  return space > 0 ? space + 1 : 190;
}

export function createPlayback(meter, indicate) {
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

  function fail() {
    const turn = active;
    close();
    turn?.done('Voz neural indisponível. Confira a conexão. A resposta está no chat.');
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
        if (turn && turn === active) turn.queued = data;
        pump();
      };
    } catch {
      fail();
    }
  }

  function play({ pcm, rate }) {
    const buffer = context.createBuffer(1, pcm.length, rate);
    buffer.copyToChannel(pcm, 0);
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const start = context.currentTime;
    source.onended = () => {
      source = undefined;
      cancelAnimationFrame(frame);
      meter.style.removeProperty('--level');
      pump();
    };
    source.start();
    indicate('reply', 'Sherlock falando');
    function draw() {
      const offset = Math.floor((context.currentTime - start) * rate);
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
        worker.postMessage(turn.parts.shift());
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
    const turn = { done, parts: [], finished: false };
    active = turn;
    preload();
    let pending = '';
    function consume() {
      while (pending) {
        const end = nextBoundary(pending, turn.finished);
        if (!end) break;
        const part = spokenText(pending.slice(0, end));
        pending = pending.slice(end);
        if (/[\p{L}\p{N}]/u.test(part)) turn.parts.push(part);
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

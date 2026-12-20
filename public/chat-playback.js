function speechParts(answer) {
  const plain = answer.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>]+\s*/gm, '').replace(/[*_`]/g, '').trim();
  const sentences = new Intl.Segmenter('pt-BR', { granularity: 'sentence' });
  const parts = [];
  for (const { segment } of sentences.segment(plain)) {
    for (const chunk of segment.match(/.{1,190}(?:\s|$)|.{1,190}/gu) ?? []) {
      if (/[\p{L}\p{N}]/u.test(chunk)) parts.push(chunk.trim());
    }
  }
  return parts;
}

export function createPlayback(meter, indicate) {
  let context;
  let worker;
  let source;
  let frame;
  let playing = false;

  function close() {
    playing = false;
    cancelAnimationFrame(frame);
    if (source) {
      source.onended = null;
      source.stop();
      source = undefined;
    }
    worker?.terminate();
    worker = undefined;
    void context?.close();
    context = undefined;
    meter.style.removeProperty('--level');
  }

  function read(answer, done) {
    if (playing) close();
    const parts = speechParts(answer);
    if (!parts.length) return done();
    playing = true;
    let queued;
    let waiting = true;
    function fail() {
      close();
      done('Voz neural indisponível. Confira a conexão. A resposta está no chat.');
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
        if (queued) {
          const part = queued;
          queued = undefined;
          play(part);
        } else if (waiting) {
          indicate('waiting', 'Preparando voz…');
        } else {
          playing = false;
          done();
        }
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
      // Synthesize one sentence ahead while the current sentence plays.
      if (parts.length) {
        waiting = true;
        worker.postMessage(parts.shift());
      }
    }

    try {
      context ??= new AudioContext();
      worker ??= new Worker('/chat-synthesize.js', { type: 'module' });
      const current = worker;
      worker.onerror = () => { if (current === worker) fail(); };
      worker.onmessage = ({ data }) => {
        if (current !== worker) return;
        if (data.error || !data.pcm?.length) return fail();
        waiting = false;
        if (source) queued = data;
        else play(data);
      };
      worker.postMessage(parts.shift());
      void context.resume().catch(() => { if (current === worker) fail(); });
    } catch {
      fail();
    }
  }
  return { read, close };
}

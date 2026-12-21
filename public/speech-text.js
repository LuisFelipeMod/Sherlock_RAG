const abbreviations = {
  'sr.': 'senhor', 'sra.': 'senhora', 'dr.': 'doutor', 'dra.': 'doutora',
  'prof.': 'professor', 'profa.': 'professora', 'pág.': 'página', 'p. ex.': 'por exemplo',
};
const initials = { API: 'a pê i', IA: 'i a', MCP: 'eme cê pê', SQL: 'ésse quê éle', TI: 'tê i' };

function speakTime(hour, minute) {
  const hours = Number(hour);
  const minutes = Number(minute);
  const time = hours === 1 ? 'uma hora' : `${hours} horas`;
  return minutes ? `${time} e ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}` : time;
}

export function spokenText(text) {
  return text
    .replace(/!?(?:\[([^\]]+)\])\([^\s)]+(?:\([^)]*\)[^\s)]*)*\)/gu, '$1')
    .replace(/https?:\/\/[^\s<]+/giu, (link) => link.match(/[.!?,;:]+$/u)?.[0] ?? '')
    .replace(/^\s*(?:[#>]+|[-+*]|\d+[.)])\s+/gmu, '')
    .replace(/[*_`~|]/gu, ' ')
    .replace(/\b(?:sra?|dra?|profa?|pág|p\.\s*ex)\.(?=\s|$)/giu, (match) =>
      abbreviations[match.toLowerCase().replace(/\.\s*ex\./u, '. ex.')])
    .replace(/\b([01]?\d|2[0-3])(?:h([0-5]\d)?|:([0-5]\d))\b/giu, (_match, hour, afterH, afterColon) =>
      speakTime(hour, afterH ?? afterColon ?? 0))
    .replace(/\b(API|IA|MCP|SQL|TI)(s)?\b/gu, (_match, name, plural) => initials[name] + (plural ?? ''))
    .replace(/(\d)\s*%/gu, '$1 por cento')
    .replace(/(?<=\d),(?=\d)/gu, ' vírgula ')
    .replace(/[ \t]+([,.:;!?])/gu, '$1')
    .replace(/\s+/gu, ' ').trim();
}

export function nextSpeechPart(text, finished) {
  // Prefer a sentence or a paragraph boundary. Split very long sentences at a
  // clause when possible so the synthesizer can still start promptly.
  let end = 0;
  let pauseMs = 0;
  for (const match of text.matchAll(/\n+|[.!?…]+["”’*)\]]*(?=\s|$)/gu)) {
    const boundary = match.index + match[0].length;
    if (boundary > 300) break;
    if (match[0] === '.') {
      const prefix = text.slice(0, boundary);
      if (/(?:^|\s)(?:sr|sra|dr|dra|prof|profa|ex|pág|[a-z])\.$/iu.test(prefix)) continue;
      if (/(?:^|\n)\s*\d+\.$/u.test(prefix)) continue;
      if (boundary === text.length && /\d\.$/u.test(prefix) && !finished) continue;
    }
    const paragraph = match[0].includes('\n') || /^\s*\n/u.test(text.slice(boundary));
    if (!text.slice(0, boundary).trim()) continue;
    end = boundary;
    pauseMs = paragraph ? 230 : 155;
    break;
  }
  if (!end && text.length > 300) {
    const clauses = Array.from(text.slice(0, 300).matchAll(/[,;:—](?=\s)/gu));
    const clause = clauses.at(-1);
    if (clause && clause.index >= 100) {
      end = clause.index + 1;
      pauseMs = 95;
    } else {
      const space = text.lastIndexOf(' ', 300);
      end = space >= 100 ? space + 1 : 300;
      pauseMs = 55;
    }
  }
  if (!end && finished) end = text.length;
  if (!end) return null;
  return { consumed: end, text: spokenText(text.slice(0, end)), pauseMs };
}

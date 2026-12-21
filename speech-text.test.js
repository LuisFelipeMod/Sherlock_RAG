import assert from 'node:assert/strict';
import test from 'node:test';
import { nextSpeechPart, spokenText } from './public/speech-text.js';

test('a fala expande horários, siglas e percentuais sem cortar abreviações', () => {
  const response = 'A Dra. Ana marcou a revisão da API às 14:30. O tempo caiu 12,5%.';
  const first = nextSpeechPart(response, true);
  assert.equal(first.text, 'A doutora Ana marcou a revisão da a pê i às 14 horas e 30 minutos.');
  assert.equal(spokenText(response.slice(first.consumed)), 'O tempo caiu 12 vírgula 5 por cento.');
  assert.equal(spokenText('Horário previsto, 01h01.'), 'Horário previsto, uma hora e 1 minuto.');
});

test('a fala preserva o rótulo dos links e faz uma pausa maior entre parágrafos', () => {
  const response = 'Veja [o guia](https://example.com/guia).\n\nA reunião foi confirmada. Próxima pergunta?';
  const first = nextSpeechPart(response, true);
  const second = nextSpeechPart(response.slice(first.consumed), true);
  assert.equal(first.text, 'Veja o guia.');
  assert.equal(second.text, 'A reunião foi confirmada.');
  assert.ok(first.pauseMs > second.pauseMs);
});

test('uma frase longa usa uma quebra de oração antes de interromper o texto no meio', () => {
  const clause = 'Durante a reunião, falamos sobre os próximos passos, as datas de entrega e o que cada equipe assumiria nesse projeto;';
  const response = clause + ' ' + 'depois conversamos bastante sobre isso '.repeat(6) + 'até o fim da tarde.';
  const first = nextSpeechPart(response, true);
  assert.equal(first.text, clause);
  assert.equal(first.consumed, clause.length);
});

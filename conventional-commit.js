import { z } from 'zod';

const headerPattern = /^[\p{L}][\p{L}\p{N}_-]*(?:\(([^()]+)\))?!?: \S.*$/u;
const footerPattern = /^(BREAKING CHANGE|[\p{L}\p{N}_-]+)(?:: | #)(.*)$/iu;
const breakingToken = /^BREAKING[ -]CHANGE(?= *:| +#|$)/i;
const breakingFooter = /^BREAKING[ -]CHANGE: /;

export const commitInstruction = [
  'Sempre que o usuário pedir para criar, refazer ou emendar um commit Git, chame validar_commit_convencional com a mensagem final de cada commit antes de executar o Git.',
  'Inspecione as mudanças que entrarão no commit para escolher o tipo e a descrição. Use feat para funcionalidades, fix para correções e ! ou um rodapé BREAKING CHANGE para mudanças incompatíveis.',
  'Execute o commit no repositório do usuário somente após a ferramenta retornar valida: true. Use a mensagem retornada integralmente como entrada literal do Git, por exemplo pela entrada padrão com git commit --cleanup=verbatim --file=-. Se a mensagem mudar ou for rejeitada, valide novamente antes de executar.',
  'Se o cliente não tiver acesso ao Git, valide e entregue a mensagem ao usuário sem afirmar que o commit foi criado.',
].join(' ');

function validationError(message) {
  if (/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/u.test(message)) {
    return 'A mensagem contém caracteres de controle ou quebras de linha inválidas.';
  }
  const lines = message.split('\n');
  const header = headerPattern.exec(lines[0]);
  if (!header || (header[1] !== undefined && !header[1].trim())) {
    return 'Use o formato tipo(escopo)!: descrição, com escopo e ! opcionais. Exemplo: fix(mcp): corrige a validação.';
  }
  if (lines.length > 1 && lines[1].trim()) {
    return 'Insira uma linha em branco entre o cabeçalho e o corpo ou os rodapés.';
  }

  // Um rodapé começa depois de uma linha em branco ou continua a sequência de rodapés.
  let footer;
  for (let index = 2; index < lines.length; index++) {
    if (!footer && lines[index - 1].trim()) continue;
    const line = lines[index];
    if (breakingToken.test(line) && !breakingFooter.test(line)) {
      return 'Use BREAKING CHANGE: descrição ou BREAKING-CHANGE: descrição no rodapé.';
    }
    const nextFooter = footerPattern.exec(line);
    if (nextFooter) {
      if (footer && !footer.hasValue) return `Informe um valor para o rodapé ${footer.token}.`;
      const [, token, value] = nextFooter;
      footer = { token, hasValue: Boolean(value.trim()) };
    } else if (footer && line.trim()) {
      footer.hasValue = true;
    }
  }
  if (footer && !footer.hasValue) return `Informe um valor para o rodapé ${footer.token}.`;
}

export function registerCommitTool(server, metadata) {
  server.registerTool('validar_commit_convencional', {
    title: 'Validar mensagem de Conventional Commit',
    description: 'Chame antes de cada commit Git solicitado pelo usuário. Passe a mensagem final completa com cabeçalho, corpo e rodapés. Execute o commit somente com a mensagem retornada como válida.',
    inputSchema: {
      mensagem: z.string().max(45_000).describe('Mensagem final que será enviada ao Git.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: metadata,
  }, ({ mensagem }) => {
    const message = mensagem.replaceAll('\r\n', '\n');
    const error = validationError(message);
    const result = error ? { valida: false, erro: error } : { valida: true, mensagem: message };
    return { content: [{ type: 'text', text: JSON.stringify(result) }], ...(error && { isError: true }) };
  });
}

# Sherlock

Sherlock reúne seu perfil profissional, projetos e outras notas em uma base única. Você administra os dados no navegador. O chat do painel usa o Sherlock MCP para consultar suas notas. Codex, Claude e Grok podem acessar a base com chaves de API em `/mcp`. Quando o OAuth 2.1 está habilitado, ChatGPT e Gemini também podem consultar a base por `/mcp-oauth`.

```mermaid
flowchart LR
  U["Painel no celular ou computador"] --> S["Serviço privado"]
  C["Codex, Claude e Grok"] -->|MCP com chave de API| S
  O["ChatGPT e Gemini"] -->|MCP com OAuth 2.1| S
  S --> B["SQLite em volume persistente"]
  S -->|Chat em /chat| L["APIs da OpenAI, Anthropic e Google"]
```

A primeira versão busca palavras-chave em português e ignora diferenças de acentuação. Cada resultado inclui o título, a fonte informada e a data da última edição. A IA escolhida gera as respostas e decide quando consultar a base. O painel de notas e o MCP funcionam sem chave de API de modelo.

Com o serviço rodando, abra a opção **Documentação** no painel ou acesse o [guia local](http://127.0.0.1:8787/documentacao/) para ver o passo a passo com um exemplo de nota.

## Abrir neste computador

1. Com Node.js 24 ou superior, instale as dependências e inicie o serviço.

   ```bash
   npm ci
   npm run setup
   npm start
   ```

2. Abra [o painel local](http://127.0.0.1:8787). Cole a chave `RAG_ADMIN_TOKEN` do arquivo `.env`.
3. Crie uma nota de perfil e uma por projeto. Busque uma tecnologia ou um nome para conferir o resultado.

O banco local fica em `data/memoria.sqlite`. O arquivo `.env` e a pasta `data/` ficam fora do Git. O painel exporta as notas como JSON. Para cópia completa e restauração, use o arquivo SQLite com o serviço parado ou o backup do volume na hospedagem.

## Abrir em outro dispositivo na mesma rede Wi-Fi

```bash
npm run lan
```

No celular ou em outro computador conectado à mesma rede, abra o endereço **Acesso na rede local** exibido no terminal, por exemplo `http://192.168.1.25:8787`. Entre com a chave de administração do Sherlock. Se houver vários endereços, use o IP da interface conectada à sua rede Wi-Fi.

Use o modo LAN em uma rede de confiança, pois a conexão usa HTTP. Para instalar o app no celular e usar recursos do navegador que exigem HTTPS, siga a seção **Instalar no celular**.

## Conversar no painel

Em `/chat`, o Sherlock já está conectado à sua base pelo MCP. O modelo escolhido pode buscar trechos, listar notas e ler uma nota completa para responder. O [guia do chat no painel](http://127.0.0.1:8787/documentacao/#chat) mostra como experimentar com uma nota de exemplo.

Use **Raciocínio** para escolher **Baixo**, **Médio** ou **Alto** para a próxima mensagem. **Padrão do modelo** usa o nível escolhido pelo provedor. Os níveis disponíveis dependem do modelo.

### Usar o plano ChatGPT

Abra **Chat → Conectar ChatGPT → Continuar com ChatGPT** e autorize o uso do plano. Na volta, **Modelo de IA** lista os modelos que sua conta disponibiliza ao Sherlock. Escolha uma opção **Plano ChatGPT** para usar a franquia da assinatura. A autorização fica associada ao dispositivo do painel. **Desconectar ChatGPT** remove essa conexão. As opções **OpenAI**, **Claude** e **Gemini** usam as chaves de API do servidor.

Na instalação local, o retorno da autorização usa `http://127.0.0.1:8787/auth/chatgpt/callback` (ou a porta configurada). Abra o chat no computador que executa o servidor. Use uma janela normal do navegador para manter sua sessão após fechar o aplicativo. [Integração local que usa o plano ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)

Para habilitar em um domínio HTTPS hospedado, o operador precisa de um cliente registrado e aprovado pela OpenAI para usar o plano via Responses. Registre o retorno exato `https://seu-dominio/auth/chatgpt/callback`, defina `CHATGPT_CLIENT_ID` e, para cliente confidencial com autenticação por formulário, `CHATGPT_CLIENT_SECRET`. Reinicie o servidor. O cadastro deve autorizar o escopo `chatgpt.tokens.use.direct`. O botão fica oculto na hospedagem até configurar o cliente. [Cadastro para hospedagem](https://openai.com/form/sign-in-with-chatgpt-interest/)

### Usar uma chave de API

1. Configure pelo menos um provedor no `.env` local ou nas variáveis do serviço no Railway.

   | Provedor | Chave | Modelo padrão | Variável para trocar o modelo |
   | --- | --- | --- | --- |
   | OpenAI | `OPENAI_API_KEY` | `gpt-6.2-sol` | `SHERLOCK_OPENAI_MODEL` |
   | Claude | `ANTHROPIC_API_KEY` | `claude-sonnet-5-5` | `SHERLOCK_ANTHROPIC_MODEL` |
   | Gemini | `GEMINI_API_KEY` | `gemini-3.8-flash` | `SHERLOCK_GEMINI_MODEL` |

2. Reinicie o serviço. Acesse `/chat` no domínio do Sherlock ([chat local](http://127.0.0.1:8787/chat)) e entre com a chave de administração. Em **Modelo de IA**, escolha um dos modelos disponíveis. Digite “Quais projetos estão registrados na minha base?” e clique em **Enviar**.
3. Quando houver resultados da base, expanda a contagem de notas consultadas abaixo da resposta. Cada item mostra o título, a fonte informada e a data de atualização. Clique no título para ler a nota e use **Voltar à conversa** para retomar o chat.
4. Para ampliar a conversa, clique em **Tela cheia**. Volte pelo botão **Sair da tela cheia** ou pela tecla `Esc`. As mensagens e o rascunho são preservados ao alternar a visualização.

Se o seletor mostrar **Nenhum modelo configurado**, confira a chave do provedor no ambiente do servidor, reinicie o serviço e clique em **Recarregar modelos**.

O chat usa chaves de API da OpenAI, da Anthropic ou do Google. As chaves ficam no servidor. Para usar um modelo específico do Codex, configure `SHERLOCK_OPENAI_MODEL` com um identificador disponível na sua conta que aceite a Responses API e chamadas de função. A integração do aplicativo Codex pelo endereço MCP continua disponível na seção **Conectar as IAs**. [OpenAI](https://developers.openai.com/api/docs/quickstart) · [Anthropic](https://platform.claude.com/docs/en/api/overview)

Para usar o Gemini, crie uma chave no Google AI Studio e configure `GEMINI_API_KEY`. Escolha um modelo em **Modelo de IA**. O chat consulta o catálogo com essa chave e exclui variantes especializadas em tarefas como geração de imagens e síntese de voz. A lista fica em cache por até cinco minutos. O acesso, as cotas e o suporte a ferramentas pela Interactions API variam por modelo. `SHERLOCK_GEMINI_MODEL` define o modelo preferido na lista e o modelo de reserva se o catálogo não puder ser carregado. [Chaves da API Gemini](https://ai.google.dev/gemini-api/docs/api-key) · [Modelos Gemini](https://ai.google.dev/gemini-api/docs/models)

O catálogo não informa a cota restante. Quando o Gemini devolver HTTP 429 no chat, o Sherlock oculta o modelo até o prazo de nova tentativa ou, para o limite diário de requisições, até a próxima meia-noite no horário do Pacífico. Use **Recarregar modelos** para atualizar o seletor. [Limites do Gemini](https://aistudio.google.com/docs/rate-limits)

O servidor conecta o chat ao mesmo Sherlock MCP por um transporte local em memória. Ao enviar uma pergunta, o provedor escolhido recebe até seis trocas anteriores da conversa aberta e o resultado das consultas que solicitar ao Sherlock.

Abra **Conversas** para retomar um chat salvo ou use **Nova conversa** para iniciar com um contexto vazio. O histórico é salvo no navegador à medida que as respostas chegam e permanece ao recarregar a página ou reabrir o navegador no mesmo perfil e endereço. Para apagá-lo, escolha **Conversas → Limpar conversas**.

- Pressione **Enter** para enviar ou **Shift+Enter** para inserir uma quebra de linha.
- Use **Anexar áudio** para enviar um arquivo de até 10 MB ou **Gravar áudio** para gravar até dois minutos no microfone. A esfera cinza indica que o microfone está desligado. Durante a gravação, ela fica verde e reage ao volume. Clique em **Enviar gravação** ou **Cancelar**.
- Ao escolher um modelo do **Plano ChatGPT**, o navegador transcreve em português com [Whisper Small](https://huggingface.co/Xenova/whisper-small). O primeiro uso baixa o modelo e requer internet. O áudio fica no dispositivo. O limite para anexos nesse modo é de cinco minutos. Esse modo também funciona quando falta a chave da OpenAI. Com a chave configurada e um modelo de API selecionado, a transcrição usa `OPENAI_API_KEY` e a [API de transcrição da OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text). O texto transcrito aparece no histórico e segue para o modelo selecionado.
- Ative **Chat por voz** e diga “Sherlock” seguido do pedido. O microfone e o [reconhecimento de voz do navegador](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) precisam estar disponíveis. O navegador pode enviar o áudio ao seu serviço de reconhecimento.
- Com o Chat por voz ligado, ative **Escuta Ativa** para usar a conversa ao redor como contexto. O painel guarda até 48 mil caracteres recentes de fala reconhecida, a partir da ativação, na memória da aba. Diga “Sherlock, o que combinamos sobre o prazo?” para enviar a pergunta e o contexto ao modelo escolhido. A transcrição é descartada ao desligar a escuta, sair do chat ou iniciar uma nova conversa.
- O Sherlock lê as respostas aos pedidos por voz com a [voz neural brasileira Faber do Piper](https://huggingface.co/rhasspy/piper-voices/tree/main/pt/pt_BR/faber/medium). O primeiro uso baixa o modelo. O dispositivo gera a fala localmente com o [eSpeak NG](https://github.com/echogarden-project/espeak-ng-emscripten) para a pronúncia e o ONNX Runtime para a síntese. A esfera azul acompanha o volume da resposta. O microfone pausa durante a fala do Sherlock e volta a ouvir ao final ou quando você clica em **Parar fala**.
- Use **Voz do Sherlock** nas configurações do chat para escolher **Faber**, **Santa (Kokoro)** ou **Alex (Kokoro)**. A escolha fica salva no navegador. Santa e Alex são vozes em português brasileiro e rodam localmente. No primeiro uso, o navegador baixa o modelo. [Vozes do Kokoro](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md#brazilian-portuguese)

## Instalar no celular

Abra o endereço HTTPS do Sherlock no celular. A instalação abre o **Chat** pelo ícone da tela inicial. Use as abas do painel para acessar **Minha base** e **Dispositivos**.

- **Android (Chrome)**. Toque em **Instalar app** quando o botão aparecer. Você também pode abrir o menu do Chrome e escolher **Adicionar à tela inicial** ou **Instalar app**, conforme a versão.
- **iPhone (Safari)**. Toque em **Compartilhar → Adicionar à Tela de Início**, ative **Abrir como App da Web** se a opção aparecer e toque em **Adicionar**.

Entre com a chave de administração caso o app peça. O chat e as notas dependem da conexão com o servidor. Depois da primeira visita com conexão, o ícone pode abrir uma tela offline com a opção de tentar novamente.

## Sessões e dispositivos

Ao entrar, o navegador recebe um cookie de sessão com vencimento fixo em três meses de calendário. No mesmo perfil de navegador, o login continua válido ao fechar o aplicativo ou desligar o dispositivo. A sessão fica registrada no SQLite da instalação. Limpar os cookies ou usar uma janela privada pode exigir uma nova entrada.

Ao clicar em **Sair**, você encerra o acesso ao painel. Na próxima entrada com a mesma chave, endereço e perfil de navegador, o Sherlock recupera a conexão criptografada do ChatGPT pelo identificador do navegador. Esse identificador fica em um cookie HttpOnly por um ano a partir da entrada ou saída e exige autenticação para recuperar o plano. Use **Desconectar ChatGPT** antes de sair para remover a autorização. Se o ChatGPT revogar a autorização, será preciso conectar a conta novamente.

O navegador guarda o modelo escolhido no armazenamento local e volta a selecioná-lo quando ele estiver disponível. Limpar os dados do site apaga essa preferência e o identificador do navegador.

Abra **Dispositivos** no painel ou acesse [a página local de dispositivos](http://127.0.0.1:8787/dispositivos). Cada linha corresponde a um perfil de navegador e mostra a chave de administração mascarada, a última atividade e o vencimento. **Desconectar** revoga aquela sessão imediatamente no servidor. O dispositivo volta à tela de entrada na próxima consulta. **Sair** revoga a sessão atual.

Para distinguir acessos com chaves diferentes, mantenha a chave principal em `RAG_ADMIN_TOKEN` e, se necessário, cadastre outras em `RAG_ADMIN_TOKENS`, separadas por vírgula. Cada uma concede acesso administrativo completo. Reinicie o serviço após a alteração. Remover uma chave encerra as sessões associadas a ela. Os conectores MCP usam chaves de leitura separadas e fazem chamadas sem sessão de navegador.

A chave opcional `RAG_MASTER_TOKEN` autentica no painel e no MCP. Ao entrar com ela, o chat também pode usar todas as ferramentas, incluindo `criar_memoria` e `atualizar_memoria`. Seu valor deve ser diferente das outras chaves configuradas. Para uma instalação com uma única chave de acesso, basta configurar `RAG_MASTER_TOKEN`.

## Documentos Markdown

Em **Documentos**, crie e consulte registros separados da memória. O texto é salvo no SQLite da instalação e pode ser copiado para o chat ou baixado como arquivo `.md`. Documentos não entram na busca de memória. Para usá-los em uma conversa, copie e envie o conteúdo manualmente.

Para guardar uma conversa, peça ao Sherlock que crie um documento. A ferramenta MCP `criar_documento` também está disponível para clientes com chave de escrita. A criação ocorre apenas quando solicitada e a ferramenta retorna o título e o identificador do registro.

## Alimentar o perfil e os projetos

Comece pelo currículo mais recente, pelas descrições dos projetos atuais e por anotações que registrem decisões ou resultados. Organize o texto em notas curtas para a IA recuperar o contexto específico. Mantenha a fonte e as datas que aparecem nos originais. Quando um dado estiver desatualizado, edite a nota correspondente. O campo `Fonte` pode ser o nome de um arquivo, link ou referência a uma conversa.

| Nota | Informações que vale extrair |
| --- | --- |
| Perfil profissional | Área de atuação, experiências, tecnologias, resultados comprovados e objetivos atuais |
| Um projeto por nota | Problema, sua contribuição, tecnologias, decisões, resultados, status e próximo passo |
| Preferências de trabalho | Formato de resposta, convenções e preferências que você deseja reaproveitar em conversas |

O painel aceita texto colado, incluindo Markdown. Arquivos como PDFs, capturas e planilhas precisam ser lidos e resumidos no formato de nota. Guarde no RAG apenas o contexto que você quer disponibilizar às IAs. Senhas, chaves e credenciais ficam no seu gerenciador de senhas.

## Colocar no Railway

O Railway permite usar a base mesmo com o notebook desligado. O notebook antigo também pode rodá-la, mas precisa ficar ligado, com atualizações, backups e um caminho HTTPS estável para os conectores externos. Para começar, use um novo serviço no Railway com uma única réplica e um volume persistente. Compare o consumo adicional com o gasto atual no painel da conta. [Railway, preços](https://docs.railway.com/pricing)

1. Crie um serviço separado no Railway. O Railpack usa o projeto Node.js. Você pode enviar o código com `railway up` ou conectar um repositório. [Railpack](https://docs.railway.com/builds/railpack) · [Deploy pela CLI](https://docs.railway.com/cli/deploying)
2. Anexe um volume persistente em `/var/data`. Ative backups do volume conforme sua necessidade. [Volumes](https://docs.railway.com/volumes) · [Backups](https://docs.railway.com/volumes/backups)
3. Em Networking, gere um domínio público HTTPS para o serviço. Em Deploy, use `npm start` como comando inicial e `/healthz` como caminho da checagem. [Rede pública](https://docs.railway.com/networking/public-networking) · [Healthcheck](https://docs.railway.com/deployments/healthchecks)
4. Configure as variáveis abaixo no serviço. Use chaves próprias para a hospedagem, com o mesmo formato das que `npm run setup` gera localmente. Pode gerar novas chaves com `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` e inserir cada uma diretamente no painel do Railway.

   | Variável | Valor |
   | --- | --- |
   | `HOST` | `0.0.0.0` |
   | `RAG_PUBLIC_ORIGIN` | `https://seu-dominio.up.railway.app` sem barra final |
   | `RAG_DB` | `/var/data/memoria.sqlite` |
   | `RAG_ADMIN_TOKEN` | Chave do painel |
   | `RAG_MASTER_TOKEN` | Chave opcional com acesso total ao painel e ao MCP |
   | `RAG_MCP_TOKENS` | Chaves de leitura do MCP, separadas por vírgulas |
   | `RAG_MCP_WRITE_TOKENS` | Chaves do MCP para leitura, criação e atualização de notas, separadas por vírgulas |
   | `PORT` | Use a porta fornecida pelo Railway |

5. Abra o endereço HTTPS e salve uma nota de teste. Verifique a persistência após um redeploy e então importe seu material. Use um único servidor ativo como fonte da verdade. O serviço local e o remoto usam arquivos de banco distintos.

Para habilitar a rota para ChatGPT e Gemini, configure também o [OAuth 2.1 no MCP](#oauth-21-no-mcp-para-chatgpt-e-gemini).

## Conectar as IAs

O endereço MCP para clientes que usam chave de API é o domínio do serviço mais `/mcp`. Use uma chave exclusiva por cliente. Chaves em `RAG_MCP_TOKENS` dão acesso de leitura. Chaves em `RAG_MCP_WRITE_TOKENS` também habilitam `criar_memoria` e `atualizar_memoria`. Cadastre a chave no servidor e use o mesmo valor na variável que o conector usa para autenticar, como `RAG_CODEX_WRITE_TOKEN` no Codex. Reinicie o serviço após alterar as chaves.

`criar_memoria` recebe `title` (título), `category` (`perfil`, `projeto` ou `outro`), `body` (conteúdo) e, opcionalmente, `source` (fonte). A ferramenta retorna a nota salva com o ID. Ela fica disponível para busca e aparece no painel.

`atualizar_memoria` recebe o `id` e a `version` retornados por `ler_memoria`, além de pelo menos um dos campos `title`, `category`, `body` ou `source`. Campos omitidos mantêm seus valores. A ferramenta retorna a nota salva com a nova versão. Em caso de conflito, leia a nota novamente antes de atualizar.

- **Codex**. Defina `RAG_CODEX_TOKEN` com sua chave do Codex no ambiente que inicia o aplicativo ou a CLI. Registre o servidor com `codex mcp add sherlock --url https://seu-dominio.up.railway.app/mcp --bearer-token-env-var RAG_CODEX_TOKEN`. Reabra o cliente e confira a lista de ferramentas. Para um teste no mesmo computador, substitua o domínio por `http://127.0.0.1:8787`. [Codex e MCP](https://learn.chatgpt.com/docs/extend/mcp)
- **Claude**. Adicione um conector web personalizado pelo endereço MCP. Selecione **API key** e **Authorization: Bearer**, cole a chave do Claude e ative o conector na conversa. O servidor precisa ser acessível pela infraestrutura da Anthropic. [Conectores remotos do Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- **Gemini CLI**. No arquivo `~/.gemini/settings.json`, acrescente o servidor abaixo a `mcpServers`, preservando as demais configurações. Substitua `SUA_CHAVE` por uma chave de leitura do Sherlock. O arquivo conterá a chave: proteja suas permissões e não o compartilhe. Para uma instalação local no mesmo computador, use `http://127.0.0.1:8787/mcp`. Reinicie a CLI e execute `/mcp list` para verificar a conexão. [MCP no Gemini CLI](https://geminicli.com/docs/tools/mcp-server/)

  ```json
  {
    "mcpServers": {
      "sherlock": {
        "httpUrl": "https://seu-dominio.up.railway.app/mcp",
        "headers": { "Authorization": "Bearer SUA_CHAVE" }
      }
    }
  }
  ```

- **Grok**. Use **New Connector → Custom** na página de conectores. Informe o endereço e autentique com a chave do Grok quando essa opção estiver disponível na sua conta. No Grok Build, o cliente também aceita um cabeçalho `Authorization: Bearer`. [Conectores do Grok](https://docs.grok.com/grok/connectors) · [MCP no Grok Build](https://docs.grok.com/build/features/mcp-servers)
- **Celular ou computador**. Abra `/chat` no navegador para conversar pelo painel. Para usar a base dentro de outro aplicativo, ative o conector nesse cliente, como no Claude para celular. [Conectores web e de desktop do Claude](https://support.claude.com/en/articles/11725091-when-to-use-desktop-and-web-connectors)

Para favorecer a busca automática, deixe esta instrução configurada uma vez no cliente ou no projeto, se a interface permitir:

> Quando minha pergunta depender de meu perfil profissional, experiência ou projetos, consulte o conector Sherlock antes de responder. Cite a nota usada. Se não houver dados relevantes, diga isso.

Teste em uma conversa nova com “Quais dos meus projetos usam Python?”. Confira o resultado contra as notas salvas. A ferramenta de busca funciona melhor com termos específicos. As ferramentas de listar e ler ajudam a recuperar a visão geral do perfil e detalhes completos.

### OAuth 2.1 no MCP para ChatGPT e Gemini

O Sherlock emite os próprios tokens OAuth 2.1 com `oidc-provider`. A rota `/mcp-oauth` usa a chave que iniciou a sessão do painel para determinar os escopos na mesma base SQLite de `/mcp`. O botão **Conectar ChatGPT** no painel autoriza o uso da assinatura no chat do Sherlock por um fluxo separado.

| Chave usada no painel | Escopo OAuth | Ferramentas |
| --- | --- | --- |
| Principal (`RAG_ADMIN_TOKEN`) | `memoria:read` | Buscar, listar e ler notas |
| Mestra (`RAG_MASTER_TOKEN`) | `memoria:read memoria:write` ao autorizar acesso completo | Consultar, criar e atualizar notas, criar documentos e usar as ferramentas de currículo e validação de commits |

O acesso completo aparece na tela de consentimento quando o cliente pede escrita e a sessão foi iniciada com a chave mestra. A chave mestra também pode autorizar só leitura. Cada aprovação cria uma autorização própria e a renovação do token preserva os escopos concedidos.

1. Execute `npm run setup -- --oauth` para gerar a chave de assinatura e a chave dos cookies em `.env.oauth`. Guarde esse arquivo como segredo e use as mesmas chaves nos próximos deploys.
2. No Railway, abra **Variables** no serviço do Sherlock, adicione as variáveis abaixo e aplique o deploy. O emissor usa a origem pública do próprio Sherlock. [Variáveis no Railway](https://docs.railway.com/variables)

   | Variável | Valor |
   | --- | --- |
   | `RAG_PUBLIC_ORIGIN` | Origem HTTPS do Sherlock, sem caminho ou barra final |
   | `RAG_MCP_OAUTH_JWKS` | JSON privado de `.env.oauth`. Se preencher o campo individual no Railway, copie o JSON a partir de `{` até `}`. |
   | `RAG_MCP_OAUTH_COOKIE_KEY` | Valor gerado em `.env.oauth` para assinar os cookies OAuth |

3. Abra `/.well-known/oauth-protected-resource/mcp-oauth` no domínio do Sherlock e confira o recurso, o emissor e o escopo. A descoberta do emissor fica em `/.well-known/oauth-authorization-server` e publica os endereços de autorização, troca de tokens, chaves públicas, registro e revogação. O Sherlock usa Authorization Code com PKCE `S256`. A base SQLite guarda os clientes e autorizações para que a conexão sobreviva a reinícios.
4. Cadastre a URL HTTPS de `/mcp-oauth` em **Plugins → + → Add custom MCP server** no ChatGPT web ou em **Configurações → Connected Apps → Custom apps** no Gemini web, se a opção estiver disponível. Os dois podem usar o registro dinâmico (DCR). Quando o cliente abrir a tela de autorização do Sherlock, entre no painel e escolha **Autorizar leitura** ou **Autorizar acesso completo**, conforme a chave e os escopos solicitados. [ChatGPT web](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [Gemini web](https://support.google.com/gemini/answer/17209137)

Refaça a conexão se o cliente estava conectado a outro emissor OAuth ou se você quiser conceder escrita a uma conexão que já tem apenas leitura.

No **Gemini CLI**, adicione este servidor a `mcpServers` em `~/.gemini/settings.json` e execute `/mcp auth sherlock`. O cliente OAuth `sherlock-gemini-cli` já está cadastrado no Sherlock. O exemplo pede leitura. Para autorizar acesso completo com a chave mestra, acrescente `memoria:write` a `scopes`. [OAuth no Gemini CLI](https://geminicli.com/docs/tools/mcp-server/#managing-oauth-authentication)

```json
{
  "mcpServers": {
    "sherlock": {
      "httpUrl": "https://seu-dominio/mcp-oauth",
      "oauth": {
        "enabled": true,
        "clientId": "sherlock-gemini-cli",
        "scopes": ["memoria:read"]
      }
    }
  }
}
```

## Fazer commits com Sherlock

Ao receber um pedido de commit, o cliente MCP inspeciona as mudanças e chama `validar_commit_convencional` com a mensagem completa. Depois que a ferramenta retornar `valida: true`, o cliente com acesso ao repositório executa o Git localmente com a mensagem devolvida. No chat do painel, o Sherlock entrega a mensagem validada para uso no repositório.

A ferramenta aceita chaves MCP de leitura e segue o formato `tipo(escopo)!: descrição`, com escopo e `!` opcionais. Por exemplo, `fix(mcp): corrige a paginação`. Se a mensagem mudar, valide a nova versão antes de executar o commit. [Conventional Commits 1.0.0](https://www.conventionalcommits.org/pt-br/v1.0.0/)

## Criar ou otimizar um currículo para uma vaga

Peça “Adapte meu currículo para esta vaga” no chat do Sherlock ou em um cliente conectado ao MCP. Inclua a descrição completa da vaga e o CV base, se houver. Clientes com navegação podem usar o link da vaga. No chat do painel ou se o cliente não conseguir ler a página, cole a descrição completa.

A ferramenta `otimizar_curriculo` valida a presença da descrição e entrega as regras de adaptação ao modelo da conversa. O modelo usa o currículo base e os fatos confirmados disponíveis para entregar o CV em Markdown, uma tabela de aderência, três perguntas de validação, uma nota estimada de ATS de 0 a 100 e sugestões de melhoria. A avaliação usa o CV final e a vaga. Chaves MCP de leitura também dão acesso à ferramenta.

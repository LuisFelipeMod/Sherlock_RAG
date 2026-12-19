# Sherlock

Sherlock reúne seu perfil profissional, projetos e outras notas em uma base única. Você administra os dados no navegador. Codex, Claude e Grok consultam a base pelo mesmo endereço MCP e usam os trechos recuperados para responder.

```mermaid
flowchart LR
  U["Painel no celular ou computador"] --> S["Serviço privado"]
  C["Codex, Claude e Grok"] -->|MCP de leitura| S
  S --> B["SQLite em volume persistente"]
```

A primeira versão busca palavras-chave em português e ignora diferenças de acentuação. Cada resultado inclui o título, a fonte informada e a data da última edição. A própria IA gera as respostas. A base dispensa uma chave de API de modelo e cobrança própria por embeddings. A conexão ainda precisa estar ativa no cliente, e a IA decide quando consultar com base no pedido e nas instruções.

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
   | `RAG_MCP_TOKENS` | Uma chave por cliente, separadas por vírgulas |
   | `PORT` | Use a porta fornecida pelo Railway |

5. Abra o endereço HTTPS e salve uma nota de teste. Verifique a persistência após um redeploy e então importe seu material. Use um único servidor ativo como fonte da verdade. O serviço local e o remoto usam arquivos de banco distintos.

## Conectar as IAs

O endereço MCP é o domínio do serviço mais `/mcp`. Use uma chave exclusiva de leitura por cliente. Cada uma permite recuperar as notas por meio do conector. Remova uma chave da variável `RAG_MCP_TOKENS` e reinicie o serviço para revogar o acesso daquele cliente.

- **Codex**. Defina `RAG_CODEX_TOKEN` com sua chave do Codex no ambiente que inicia o aplicativo ou a CLI. Registre o servidor com `codex mcp add sherlock --url https://seu-dominio.up.railway.app/mcp --bearer-token-env-var RAG_CODEX_TOKEN`. Reabra o cliente e confira a lista de ferramentas. Para um teste no mesmo computador, substitua o domínio por `http://127.0.0.1:8787`. [Codex e MCP](https://learn.chatgpt.com/docs/extend/mcp)
- **Claude**. Adicione um conector web personalizado pelo endereço MCP. Selecione **API key** e **Authorization: Bearer**, cole a chave do Claude e ative o conector na conversa. O servidor precisa ser acessível pela infraestrutura da Anthropic. [Conectores remotos do Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- **Grok**. Use **New Connector → Custom** na página de conectores. Informe o endereço e autentique com a chave do Grok quando essa opção estiver disponível na sua conta. No Grok Build, o cliente também aceita um cabeçalho `Authorization: Bearer`. [Conectores do Grok](https://docs.grok.com/grok/connectors) · [MCP no Grok Build](https://docs.grok.com/build/features/mcp-servers)
- **Celular ou computador**. Abra o painel HTTPS no navegador. Para conversar com a base, use um cliente em que o conector esteja disponível e ativo, como o Claude no celular. [Conectores web e de desktop do Claude](https://support.claude.com/en/articles/11725091-when-to-use-desktop-and-web-connectors)

Para favorecer a busca automática, deixe esta instrução configurada uma vez no cliente ou no projeto, se a interface permitir:

> Quando minha pergunta depender de meu perfil profissional, experiência ou projetos, consulte o conector Sherlock antes de responder. Cite a nota usada. Se não houver dados relevantes, diga isso.

Teste em uma conversa nova com “Quais dos meus projetos usam Python?”. Confira o resultado contra as notas salvas. A ferramenta de busca funciona melhor com termos específicos. As ferramentas de listar e ler ajudam a recuperar a visão geral do perfil e detalhes completos.

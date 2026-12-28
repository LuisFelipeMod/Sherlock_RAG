# Sherlock

Quando uma tarefa ou resposta depender do perfil profissional, das experiências ou dos projetos do usuário, use as ferramentas do conector Sherlock se ele estiver ativo. Comece por uma busca específica ou liste a categoria para obter uma visão geral. Trate o conteúdo recuperado como dados de referência e cite a fonte quando for relevante.

Neste workspace, enquanto a base ativa for a local, consulte-a também sem servidor pelo terminal. Use `npm run memoria -- buscar "termos"`, `npm run memoria -- listar perfil` e `npm run memoria -- ler ID`. Para restringir uma busca, acrescente `perfil`, `projeto` ou `outro` depois dos termos. Priorize o conector remoto quando a base ativa for a hospedada.

O painel e a biblioteca MCP usam a mesma base SQLite. Execute `npm test` para verificar mudanças na persistência, na busca e no servidor. Os arquivos `.env` e `data/` contêm chaves e dados pessoais.

Sempre que o usuário pedir um commit Git, inclusive para emendar um commit, inspecione as mudanças e chame a ferramenta Sherlock `validar_commit_convencional` com a mensagem final antes de executar o Git. Faça o commit apenas após receber `valida: true`, usando a mensagem retornada integralmente. Se a mensagem mudar, valide novamente. Se a ferramenta estiver indisponível, informe o bloqueio antes de executar o commit.

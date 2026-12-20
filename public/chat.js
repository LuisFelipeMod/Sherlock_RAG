export function createChat({ request, dates, onOpenNote }) {
  const byId = (id) => document.getElementById(id);
  const form = byId('chat-form');
  const panel = byId('chat-panel');
  const fullscreen = byId('chat-fullscreen');
  const input = byId('chat-input');
  const provider = byId('chat-provider');
  const effort = byId('chat-effort');
  const providerStatus = byId('chat-provider-status');
  const retry = byId('chat-provider-retry');
  const planSettings = byId('plan-settings');
  const planAccount = byId('plan-account');
  const planLogin = byId('plan-login');
  const planSwitch = byId('plan-switch');
  const planRemove = byId('plan-remove');
  const send = byId('chat-send');
  const newChat = byId('chat-new');
  const messages = byId('chat-messages');
  const empty = byId('chat-empty');
  const examples = [...byId('chat-examples').querySelectorAll('button')];
  const status = byId('chat-status');
  const error = byId('chat-error');

  let history = [];
  let modelRequest;
  let pending;
  let loaded = false;

  function setExpanded(expanded) {
    panel.classList.toggle('expanded', expanded);
    fullscreen.textContent = expanded ? 'Sair da tela cheia' : 'Tela cheia';
  }

  function restoreSize() {
    setExpanded(false);
    if (document.fullscreenElement === panel) void document.exitFullscreen().catch(() => {});
  }

  fullscreen.addEventListener('click', async () => {
    if (panel.classList.contains('expanded')) {
      restoreSize();
      return;
    }
    setExpanded(true);
    if (document.fullscreenEnabled) {
      try {
        await panel.requestFullscreen();
        if (!panel.classList.contains('expanded')) restoreSize();
      } catch {
        // Navegadores incorporados podem permitir apenas a expansão dentro da aba.
      }
    }
  });
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement !== panel) setExpanded(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel.classList.contains('expanded')) {
      restoreSize();
      fullscreen.focus();
    }
  });

  function updateControls() {
    for (const button of [planLogin, planSwitch, planRemove]) button.disabled = Boolean(modelRequest || pending);
    provider.disabled = !loaded || Boolean(pending);
    effort.disabled = !loaded || !provider.value || Boolean(pending);
    send.disabled = !provider.value || Boolean(pending);
    input.disabled = !provider.value;
    newChat.disabled = !history.length && !pending;
    for (const example of examples) example.disabled = !provider.value;
  }

  function resetConversation() {
    pending?.abort();
    pending = undefined;
    history = [];
    form.reset();
    messages.replaceChildren();
    status.textContent = '';
    error.textContent = '';
    empty.hidden = false;
    updateControls();
  }

  function scrollToMessage() {
    const scroll = byId('chat-scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }

  function renderMessage(role, text, sources = []) {
    const item = document.createElement('li');
    item.className = `chat-message ${role}`;
    const author = document.createElement('strong');
    author.textContent = role === 'user' ? 'Você' : 'Sherlock';
    const body = document.createElement('p');
    body.className = 'chat-body';
    body.textContent = text;
    item.append(author, body);

    if (sources.length) {
      const details = document.createElement('details');
      details.className = 'chat-sources';
      const summary = document.createElement('summary');
      summary.textContent = sources.length === 1 ? '1 nota consultada' : `${sources.length} notas consultadas`;
      const list = document.createElement('ul');
      for (const source of sources) {
        const entry = document.createElement('li');
        const link = document.createElement('button');
        link.type = 'button';
        link.textContent = source.title;
        link.addEventListener('click', async () => {
          link.disabled = true;
          try {
            await onOpenNote(source.id);
          } catch (failure) {
            if (failure.name !== 'AbortError') error.textContent = failure.message;
          } finally {
            link.disabled = false;
          }
        });
        const metadata = document.createElement('p');
        metadata.textContent = [source.source, dates.format(new Date(source.updatedAt))].filter(Boolean).join(' · ');
        entry.append(link, metadata);
        list.append(entry);
      }
      details.append(summary, list);
      item.append(details);
    }
    empty.hidden = true;
    messages.append(item);
    scrollToMessage();
    return item;
  }

  async function loadProviders() {
    if (loaded || modelRequest) return;
    const controller = new AbortController();
    modelRequest = controller;
    retry.hidden = true;
    providerStatus.textContent = '';
    try {
      const opts = { signal: controller.signal };
      const hash = new URLSearchParams(location.hash.slice(1));
      let planMessage = '';
      if (hash.has('planState')) {
        window.history.replaceState(null, '', location.pathname + location.search);
        try {
          await request('/chat/plan/finish', {
            ...opts, method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ state: hash.get('planState'), ticket: hash.get('ticket') }),
          });
        } catch (failure) { planMessage = failure.message; }
      }
      const [options, plan] = await Promise.all(['/chat/providers', '/chat/plan'].map(async (path) =>
        (await request(path, opts)).json()));
      if (modelRequest !== controller) return;
      planSettings.hidden = !plan.enabled;
      planAccount.textContent = plan.connected
        ? `Conta ChatGPT conectada${plan.account ? ' · ' + plan.account : ''}`
        : 'Autorize o Sherlock a usar os modelos e a franquia da sua assinatura.';
      planLogin.textContent = plan.connected ? 'Reconectar ChatGPT' : 'Continuar com ChatGPT';
      planRemove.hidden = !plan.connected;
      planSwitch.hidden = !plan.registered || plan.connected;
      if (plan.connected) {
        try {
          const models = await (await request('/chat/plan/models', opts)).json();
          options.unshift(...models);
          if (!models.length) planMessage ||= 'Sua conta não retornou modelos disponíveis para o Sherlock.';
        } catch (failure) { planMessage ||= failure.message; }
      }
      if (modelRequest !== controller) return;
      provider.replaceChildren(...options.map(({ id, label, model }) => new Option(`${label} · ${model}`, id)));
      if (!options.length) {
        provider.add(new Option('Nenhum modelo configurado', ''));
        providerStatus.textContent = plan.enabled
          ? 'Conecte seu plano ChatGPT ou configure uma chave de API no servidor.'
          : 'Configure OPENAI_API_KEY ou ANTHROPIC_API_KEY no servidor para ativar o chat.';
      }
      if (planMessage) {
        providerStatus.textContent = planMessage;
        if (options.length) {
          provider.prepend(new Option('Escolha como usar a IA', ''));
          provider.value = '';
        }
      }
      retry.hidden = Boolean(options.length) && !planMessage;
      loaded = Boolean(options.length);
    } catch (failure) {
      if (modelRequest !== controller) return;
      provider.replaceChildren(new Option('Modelos indisponíveis', ''));
      providerStatus.textContent = failure.message;
      retry.hidden = false;
    } finally {
      if (modelRequest === controller) {
        modelRequest = undefined;
        updateControls();
      }
    }
  }

  function endSession() {
    effort.value = '';
    restoreSize();
    modelRequest?.abort();
    modelRequest = undefined;
    loaded = false;
    planSettings.hidden = true;
    planAccount.textContent = '';
    provider.replaceChildren(new Option('Carregando modelos…', ''));
    providerStatus.textContent = '';
    retry.hidden = true;
    resetConversation();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const content = input.value.trim();
    if (!content || !provider.value || pending) return;

    const user = { role: 'user', content };
    const controller = new AbortController();
    pending = controller;
    const item = renderMessage(user.role, content);
    input.value = '';
    status.textContent = 'Sherlock está preparando a resposta…';
    error.textContent = '';
    updateControls();

    try {
      const response = await request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: provider.value, effort: effort.value || undefined, messages: [...history, user] }),
        signal: controller.signal,
      });
      const { answer, sources } = await response.json();
      if (pending !== controller) return;
      renderMessage('assistant', answer, sources);
      history = [...history, user, { role: 'assistant', content: answer.slice(0, 8000) }].slice(-12);
      status.textContent = 'Resposta recebida.';
    } catch (failure) {
      if (pending !== controller) return;
      item.remove();
      empty.hidden = Boolean(history.length);
      if (!input.value) input.value = content;
      status.textContent = '';
      error.textContent = failure.message;
    } finally {
      if (pending === controller) {
        pending = undefined;
        updateControls();
      }
    }
  });

  provider.addEventListener('change', updateControls);
  for (const button of [planLogin, planSwitch]) button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const response = await request('/chat/plan/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newAccount: button === planSwitch }),
      });
      const { url } = await response.json();
      location.assign(url);
    } catch (failure) {
      if (failure.name !== 'AbortError') providerStatus.textContent = failure.message;
      updateControls();
    }
  });
  planRemove.addEventListener('click', async () => {
    planRemove.disabled = true;
    let message = '';
    try { await request('/chat/plan', { method: 'DELETE' }); }
    catch (failure) { message = failure.message; }
    loaded = false;
    await loadProviders();
    if (message) providerStatus.textContent = message;
  });
  retry.addEventListener('click', () => { loaded = false; void loadProviders(); });
  newChat.addEventListener('click', () => {
    resetConversation();
    input.focus();
  });
  for (const button of examples) button.addEventListener('click', () => {
    input.value = button.dataset.prompt;
    input.focus();
  });
  updateControls();

  return { loadProviders, endSession, restoreSize };
}

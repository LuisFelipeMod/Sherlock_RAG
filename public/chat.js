import { createChatVoice } from './chat-voice.js';
import MarkdownIt from '/vendor/markdown-it.mjs';

const markdown = new MarkdownIt({ html: false, breaks: true });
markdown.validateLink = (url) => {
  try {
    const { protocol } = new URL(url, window.location.href);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
};
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.image = (tokens, index, options, env, renderer) =>
  markdown.utils.escapeHtml(renderer.renderInlineAsText(tokens[index].children, options, env));
markdown.renderer.rules.table_open = () => '<div class="chat-table"><table>\n';
markdown.renderer.rules.table_close = () => '</table></div>\n';

const preferenceKey = 'sherlock.hiddenChatModels';
const selectedModelKey = 'sherlock.selectedChatModel';
const modelKey = ({ id, model }) => id.startsWith('chatgpt:') ? id : `${id}:${model}`;
const modelLabel = ({ label, model }) => `${label} · ${model}`;
const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });

function readHiddenModels() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(preferenceKey));
    if (Array.isArray(saved)) return new Set(saved.filter((key) => typeof key === 'string'));
  } catch {
    // The filter can still work for this tab when browser storage is unavailable.
  }
  return new Set();
}

function readSelectedModel() {
  try {
    return window.localStorage.getItem(selectedModelKey);
  } catch {
    return null;
  }
}

export function createChat({ request, dates, onOpenNote }) {
  const byId = (id) => document.getElementById(id);
  const form = byId('chat-form');
  const panel = byId('chat-panel');
  const fullscreen = byId('chat-fullscreen');
  const input = byId('chat-input');
  const provider = byId('chat-provider');
  const manageModels = byId('chat-models-open');
  const modelsDialog = byId('chat-models-dialog');
  const modelsForm = byId('chat-models-form');
  const modelsList = byId('chat-models-list');
  const modelsError = byId('chat-models-error');
  const effort = byId('chat-effort');
  const providerStatus = byId('chat-provider-status');
  const retry = byId('chat-provider-retry');
  const planSettings = byId('plan-settings');
  const planSummary = byId('plan-summary');
  const planUsage = byId('plan-usage');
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
  let catalog = [];
  let hiddenModels = readHiddenModels();
  let selectedModel = readSelectedModel();
  const canSend = () => Boolean(provider.value) && !pending && !panel.hidden;
  const voice = createChatVoice({
    request, canSend, sendMessage, controlsChanged: updateControls,
    usesPlan: () => provider.value.startsWith('chatgpt:'),
  });

  function visibleModels() {
    const visible = catalog.filter((model) => !hiddenModels.has(modelKey(model)));
    return visible.length ? visible : catalog;
  }

  function renderProviders({ selected = provider.value, placeholder } = {}) {
    provider.replaceChildren(...visibleModels().map((model) => new Option(modelLabel(model), model.id)));
    if (placeholder) {
      provider.prepend(new Option(placeholder, ''));
      provider.value = '';
    } else if ([...provider.options].some(({ value }) => value === selected)) {
      provider.value = selected;
    }
  }

  function renderPlanUsage(headers) {
    const remaining = (window) => {
      const raw = headers?.get(`X-Sherlock-Plan-Remaining-${window}`);
      const value = Number(raw);
      return raw?.trim() && Number.isFinite(value) && value >= 0 && value <= 100
        ? percent.format(value / 100)
        : null;
    };
    const fiveHours = remaining('5h');
    const weekly = remaining('weekly');
    planUsage.textContent = fiveHours || weekly
      ? `Restante no plano · 5 h ${fiveHours ?? 'indisponível'} · Semanal ${weekly ?? 'indisponível'}`
      : 'Limites do plano indisponíveis.';
    byId('plan-usage-link').hidden = planUsage.hidden;
  }

  function setExpanded(expanded) {
    panel.classList.toggle('expanded', expanded);
    const label = expanded ? 'Sair da tela cheia' : 'Tela cheia';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.setAttribute('aria-pressed', String(expanded));
    fullscreen.title = label;
  }

  function restoreSize() {
    if (modelsDialog.open) modelsDialog.close();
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
    if (event.key === 'Escape' && !modelsDialog.open && panel.classList.contains('expanded')) {
      restoreSize();
      fullscreen.focus();
    }
  });

  function updateControls() {
    for (const button of [planLogin, planSwitch, planRemove]) button.disabled = Boolean(modelRequest || pending) || voice.busy;
    provider.disabled = !loaded || Boolean(pending) || voice.busy;
    manageModels.disabled = !loaded || Boolean(modelRequest || pending) || voice.busy;
    effort.disabled = !loaded || !provider.value || Boolean(pending) || voice.busy;
    send.disabled = !provider.value || Boolean(pending) || voice.busy;
    input.disabled = !provider.value;
    newChat.disabled = !history.length && !pending && !voice.busy;
    for (const example of examples) example.disabled = !provider.value;
    voice.update();
  }

  function resetConversation() {
    voice.stop();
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
    author.className = 'chat-author';
    author.textContent = role === 'user' ? 'Você' : 'Sherlock';
    const body = document.createElement(role === 'assistant' ? 'div' : 'p');
    body.className = 'chat-body';
    if (role === 'assistant') body.innerHTML = markdown.render(text);
    else body.textContent = text;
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
            await onOpenNote(source.id, link);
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
    updateControls();
    planUsage.hidden = true;
    renderPlanUsage();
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
      const [options, plan, audio] = await Promise.all([
        ...['/chat/providers', '/chat/plan'].map(async (path) => (await request(path, opts)).json()),
        request('/chat/audio', opts).then((response) => response.json()).catch(() => ({ enabled: false })),
      ]);
      if (modelRequest !== controller) return;
      voice.setApiAvailable(audio.enabled);
      planSettings.hidden = !plan.enabled;
      planUsage.hidden = !plan.connected;
      renderPlanUsage();
      planSummary.textContent = plan.connected ? 'ChatGPT conectado' : 'Conectar ChatGPT';
      planAccount.textContent = plan.connected
        ? `Conta ChatGPT conectada${plan.account ? ' · ' + plan.account : ''}`
        : 'Autorize o Sherlock a usar os modelos e a franquia da sua assinatura.';
      planLogin.textContent = plan.connected ? 'Reconectar ChatGPT' : 'Continuar com ChatGPT';
      planRemove.hidden = !plan.connected;
      planSwitch.hidden = !plan.registered || plan.connected;
      if (plan.connected) {
        try {
          const response = await request('/chat/plan/models', opts);
          const models = await response.json();
          if (modelRequest !== controller) return;
          renderPlanUsage(response.headers);
          options.unshift(...models);
          if (!models.length) planMessage ||= 'Sua conta não retornou modelos disponíveis para o Sherlock.';
        } catch (failure) { planMessage ||= failure.message; }
      }
      if (modelRequest !== controller) return;
      catalog = options;
      let placeholder;
      if (!options.length) {
        placeholder = 'Nenhum modelo configurado';
        providerStatus.textContent = plan.enabled
          ? 'Conecte seu plano ChatGPT ou configure uma chave de API no servidor.'
          : 'Configure OPENAI_API_KEY, ANTHROPIC_API_KEY ou GEMINI_API_KEY no servidor para ativar o chat.';
      }
      if (planMessage) {
        providerStatus.textContent = planMessage;
        if (options.length) placeholder = 'Escolha como usar a IA';
      }
      selectedModel = readSelectedModel() ?? selectedModel;
      const saved = visibleModels().find((model) => modelKey(model) === selectedModel);
      renderProviders({ selected: saved?.id ?? '', placeholder: saved ? undefined : placeholder });
      retry.hidden = Boolean(options.length) && !planMessage;
      loaded = Boolean(options.length);
    } catch (failure) {
      if (modelRequest !== controller) return;
      catalog = [];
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
    catalog = [];
    voice.setApiAvailable(false);
    modelsList.replaceChildren();
    modelsError.textContent = '';
    planUsage.hidden = true;
    planUsage.textContent = '';
    byId('plan-usage-link').hidden = true;
    planSettings.hidden = true;
    planSettings.open = false;
    planAccount.textContent = '';
    provider.replaceChildren(new Option('Carregando modelos…', ''));
    providerStatus.textContent = '';
    retry.hidden = true;
    resetConversation();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!voice.busy) void sendMessage(input.value.trim(), { fromInput: true });
  });

  async function sendMessage(content, { fromInput = false, voiceSession, listeningContext } = {}) {
    if (!content || !canSend()) return;

    const user = { role: 'user', content };
    const usesPlan = provider.value.startsWith('chatgpt:');
    const controller = new AbortController();
    pending = controller;
    const item = renderMessage(user.role, content);
    if (fromInput) input.value = '';
    status.textContent = 'Sherlock está preparando a resposta…';
    error.textContent = '';
    updateControls();

    try {
      const response = await request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider.value,
          effort: effort.value || undefined,
          messages: [...history, user],
          ...(voiceSession && { voice: true, listeningContext: listeningContext || undefined }),
        }),
        signal: controller.signal,
      });
      const { answer, sources } = await response.json();
      if (pending !== controller) return;
      if (usesPlan) renderPlanUsage(response.headers);
      renderMessage('assistant', answer, sources);
      history = [...history, user, { role: 'assistant', content: answer.slice(0, 8000) }].slice(-12);
      status.textContent = 'Resposta recebida.';
      voice.reply(answer, voiceSession);
    } catch (failure) {
      if (pending !== controller) return;
      if (usesPlan && failure.headers) renderPlanUsage(failure.headers);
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
  }

  provider.addEventListener('change', () => {
    const selected = catalog.find((model) => model.id === provider.value);
    if (selected) {
      selectedModel = modelKey(selected);
      try {
        window.localStorage.setItem(selectedModelKey, selectedModel);
      } catch {
        // Keep the selection for this tab when storage is unavailable.
      }
    }
    updateControls();
  });
  manageModels.addEventListener('click', () => {
    const visible = new Set(visibleModels().map(modelKey));
    modelsList.replaceChildren(...catalog.map((model) => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'model';
      checkbox.value = modelKey(model);
      checkbox.checked = visible.has(checkbox.value);
      label.append(checkbox, modelLabel(model));
      return label;
    }));
    modelsError.textContent = '';
    modelsDialog.showModal();
  });
  byId('chat-models-cancel').addEventListener('click', () => modelsDialog.close());
  modelsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const chosen = new Set(new FormData(modelsForm).getAll('model'));
    if (!chosen.size) {
      modelsError.textContent = 'Selecione pelo menos um modelo.';
      return;
    }
    for (const model of catalog) {
      const key = modelKey(model);
      if (chosen.has(key)) hiddenModels.delete(key);
      else hiddenModels.add(key);
    }
    try {
      window.localStorage.setItem(preferenceKey, JSON.stringify([...hiddenModels]));
    } catch {
      // Keep the selection for the current tab.
    }
    renderProviders();
    updateControls();
    modelsDialog.close();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!send.disabled && input.value.trim()) form.requestSubmit(send);
  });
  document.addEventListener('click', (event) => {
    if (planSettings.open && !planSettings.contains(event.target)) planSettings.open = false;
  });
  planSettings.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !planSettings.open) return;
    event.stopPropagation();
    planSettings.open = false;
    planSummary.focus();
  });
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

  return { loadProviders, endSession, restoreSize, stopVoice: voice.stop, updateControls };
}

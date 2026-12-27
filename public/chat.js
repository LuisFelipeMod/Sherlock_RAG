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
const conversationPrefix = 'sherlock.conversation.';
const activeConversationKey = 'sherlock.activeConversation';
const modelKey = ({ id, model }) => id.includes(':') ? id : `${id}:${model}`;
const modelLabel = ({ label, model }) => `${label} · ${model}`;
const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const quotaResume = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const geminiQuotaMessage = 'Modelos Gemini que atingiram um limite foram ocultados. Use Recarregar modelos para atualizar a lista.';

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
  const historyDialog = byId('chat-history-dialog');
  const historyList = byId('chat-history-list');
  const deleteConversationTemplate = byId('chat-history-delete-template');
  const historyStatus = byId('chat-history-status');
  const clearHistory = byId('chat-history-clear');
  const messages = byId('chat-messages');
  const empty = byId('chat-empty');
  const examples = [...byId('chat-examples').querySelectorAll('button')];
  const status = byId('chat-status');
  const error = byId('chat-error');

  let conversationId;
  let conversationMessages = [];
  let savedConversation;
  let restored = false;
  let modelRequest;
  let pending;
  let loaded = false;
  let catalog = [];
  let hiddenModels = readHiddenModels();
  let selectedModel = readSelectedModel();
  const canSend = () => loaded && Boolean(provider.value) && !pending && !panel.hidden;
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
    if (historyDialog.open) historyDialog.close();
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
    send.disabled = !canSend() || voice.busy;
    input.disabled = !loaded || !provider.value;
    newChat.disabled = !conversationMessages.length && !pending && !voice.busy;
    for (const example of examples) example.disabled = !provider.value;
    voice.update();
  }

  function resetConversation({ preserveLast = false } = {}) {
    voice.stop();
    pending?.abort();
    pending = undefined;
    conversationId = undefined;
    conversationMessages = [];
    savedConversation = undefined;
    try { window.sessionStorage.setItem(activeConversationKey, 'new'); } catch {}
    if (!preserveLast) {
      try { window.localStorage.removeItem(activeConversationKey); } catch {}
    }
    input.value = '';
    messages.replaceChildren();
    status.textContent = '';
    error.textContent = '';
    empty.hidden = false;
    updateControls();
  }

  function conversations() {
    const items = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(conversationPrefix)) continue;
      try {
        const saved = window.localStorage.getItem(key);
        const value = JSON.parse(saved);
        if (value?.id === key.slice(conversationPrefix.length) && Array.isArray(value.messages) &&
            value.messages.length > 0 && value.messages.length % 2 === 0 && value.messages.every((message, position) =>
              message.role === (position % 2 ? 'assistant' : 'user') &&
              typeof message.content === 'string' && (!message.sources || Array.isArray(message.sources)))) {
          items.push({ ...value, saved });
        }
      } catch {
        // Ignore incomplete or malformed records.
      }
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function saveConversation() {
    try {
      if (savedConversation) {
        const stored = window.localStorage.getItem(conversationPrefix + conversationId);
        if (stored === null) {
          resetConversation({ preserveLast: true });
          return false;
        }
        // Keep both results when the same conversation was continued in another tab.
        if (stored !== savedConversation) conversationId = undefined;
      }
      conversationId ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16)).join('-');
      const value = { id: conversationId, updatedAt: Date.now(), messages: conversationMessages };
      const saved = JSON.stringify(value);
      window.localStorage.setItem(conversationPrefix + conversationId, saved);
      savedConversation = saved;
      window.localStorage.setItem(activeConversationKey, conversationId);
    } catch {
      error.textContent = 'Não foi possível salvar a conversa neste navegador.';
    }
    try { window.sessionStorage.setItem(activeConversationKey, conversationId || 'new'); } catch {}
    return true;
  }

  function showConversation(conversation) {
    resetConversation({ preserveLast: true });
    conversationId = conversation.id;
    conversationMessages = conversation.messages;
    savedConversation = conversation.saved;
    for (const message of conversationMessages) {
      renderMessage(message.role, message.content, message.sources ?? [], message.attachments);
    }
    try {
      window.sessionStorage.setItem(activeConversationKey, conversationId);
      window.localStorage.setItem(activeConversationKey, conversationId);
    } catch {}
    updateControls();
  }

  function renderConversations() {
    historyList.replaceChildren();
    try {
      const entries = conversations();
      for (const [index, entry] of entries.entries()) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-history-entry';
        const title = document.createElement('span');
        title.textContent = entry.messages[0].content.slice(0, 90);
        const date = document.createElement('small');
        date.textContent = new Date(entry.updatedAt).toLocaleString('pt-BR');
        button.append(title, date);
        if (entry.id === conversationId) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => {
          showConversation(entry);
          historyDialog.close();
        });
        const remove = deleteConversationTemplate.content.firstElementChild.cloneNode(true);
        remove.setAttribute('aria-label', 'Excluir conversa: ' + title.textContent);
        remove.addEventListener('click', () => {
          if (!window.confirm(`Excluir a conversa “${title.textContent}”?`)) return;
          try {
            window.localStorage.removeItem(conversationPrefix + entry.id);
            if (window.localStorage.getItem(activeConversationKey) === entry.id) {
              window.localStorage.removeItem(activeConversationKey);
            }
            if (conversationId === entry.id) resetConversation({ preserveLast: true });
            renderConversations();
            const remaining = historyList.querySelectorAll('.chat-history-delete');
            (remaining[Math.min(index, remaining.length - 1)] ?? byId('chat-history-close')).focus();
          } catch {
            historyStatus.textContent = 'Não foi possível excluir esta conversa.';
          }
        });
        item.append(button, remove);
        historyList.append(item);
      }
      historyStatus.textContent = entries.length ? '' : 'Nenhuma conversa salva.';
      clearHistory.disabled = !entries.length;
    } catch {
      historyStatus.textContent = 'Não foi possível carregar as conversas deste navegador.';
      clearHistory.disabled = true;
    }
  }

  byId('chat-history-open').addEventListener('click', () => {
    renderConversations();
    historyDialog.showModal();
  });
  byId('chat-history-close').addEventListener('click', () => historyDialog.close());
  clearHistory.addEventListener('click', () => {
    if (!window.confirm('Limpar todas as conversas salvas neste navegador?')) return;
    resetConversation();
    try {
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith(conversationPrefix)) window.localStorage.removeItem(key);
      }
      window.localStorage.removeItem(activeConversationKey);
      renderConversations();
    } catch {
      historyStatus.textContent = 'Não foi possível limpar todas as conversas.';
    }
  });

  window.addEventListener('storage', (event) => {
    if (event.storageArea !== window.localStorage) return;
    if (conversationId && (event.key === null ||
        (event.key === conversationPrefix + conversationId && event.newValue === null))) {
      resetConversation({ preserveLast: true });
    }
    if (historyDialog.open) renderConversations();
  });

  function scrollToMessage() {
    const scroll = byId('chat-scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }

  function renderMessage(role, text, sources = [], attachments = []) {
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

    if (Array.isArray(attachments)) {
      for (const file of attachments) {
        if (file?.mimeType !== 'application/pdf' || typeof file.base64 !== 'string') continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-pdf-download';
        button.textContent = 'Baixar currículo em PDF';
        button.addEventListener('click', () => {
          try {
            const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'curriculo.pdf';
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
          } catch {
            error.textContent = 'Não foi possível baixar o currículo em PDF.';
          }
        });
        item.append(button);
      }
    }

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
    if (!restored) {
      restored = true;
      try {
        const id = window.sessionStorage.getItem(activeConversationKey) || window.localStorage.getItem(activeConversationKey);
        const selected = conversations().find((item) => item.id === id);
        if (selected) showConversation(selected);
      } catch {}
    }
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
      const [providerResponse, plan, audio] = await Promise.all([
        request('/chat/providers', opts),
        request('/chat/plan', opts).then((response) => response.json()),
        request('/chat/audio', opts).then((response) => response.json()).catch(() => ({ enabled: false })),
      ]);
      const options = await providerResponse.json();
      const geminiStatus = providerResponse.headers.get('X-Sherlock-Gemini-Catalog');
      const geminiLimited = providerResponse.headers.get('X-Sherlock-Gemini-Quota') === 'limited';
      if (geminiLimited) {
        planMessage ||= geminiQuotaMessage;
      } else if (geminiStatus === 'unavailable') {
        planMessage ||= 'Não foi possível listar os modelos Gemini. O modelo configurado continua disponível; tente atualizar a lista.';
      } else if (geminiStatus === 'empty') {
        planMessage ||= 'O catálogo do Gemini não retornou modelos para o chat. Você pode tentar o modelo configurado.';
      }
      if (modelRequest !== controller) return;
      voice.setAudioOptions(audio);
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
        placeholder = geminiLimited ? 'Nenhum modelo disponível' : 'Nenhum modelo configurado';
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
    voice.setAudioOptions({});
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
    resetConversation({ preserveLast: true });
    if (historyDialog.open) historyDialog.close();
    restored = false;
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!voice.busy) void sendMessage(input.value.trim(), { fromInput: true });
  });

  async function sendMessage(content, { fromInput = false, voiceSession, listeningContext } = {}) {
    if (!content || !canSend()) return;

    const user = { role: 'user', content };
    const history = conversationMessages.slice(-12).map(({ role, content }) => ({
      role, content: role === 'assistant' ? content.slice(0, 8000) : content,
    }));
    const providerId = provider.value;
    const usesPlan = providerId.startsWith('chatgpt:');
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
          provider: providerId,
          effort: effort.value || undefined,
          messages: [...history, user],
          ...(voiceSession && { voice: true, listeningContext: listeningContext || undefined }),
        }),
        signal: controller.signal,
      });
      const { answer, sources, attachments } = await response.json();
      if (pending !== controller) return;
      if (usesPlan) renderPlanUsage(response.headers);
      renderMessage('assistant', answer, sources, attachments);
      conversationMessages.push(user, { role: 'assistant', content: answer, sources, attachments });
      if (!saveConversation()) return;
      status.textContent = 'Resposta recebida.';
      voice.reply(answer, voiceSession);
    } catch (failure) {
      if (pending !== controller) return;
      if (usesPlan && failure.headers) renderPlanUsage(failure.headers);
      item.remove();
      empty.hidden = Boolean(conversationMessages.length);
      if (!input.value) input.value = content;
      status.textContent = '';
      error.textContent = failure.message;
      if (failure.headers?.get('X-Sherlock-Gemini-Quota') === 'limited') {
        catalog = catalog.filter(({ id }) => id !== providerId);
        loaded = Boolean(catalog.length);
        renderProviders({ placeholder: loaded ? 'Escolha outro modelo' : 'Nenhum modelo disponível' });
        providerStatus.textContent = geminiQuotaMessage;
        retry.hidden = false;
        const wait = Number(failure.headers.get('Retry-After'));
        if (wait > 0) error.textContent += ` Recarregue a lista a partir de ${quotaResume.format(Date.now() + wait * 1000)}.`;
      }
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

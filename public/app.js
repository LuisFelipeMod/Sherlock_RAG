import './pwa.js';
import { createDevices } from './devices.js';
import { createChat } from './chat.js';
import { createDocuments } from './documents.js';

const byId = (id) => document.getElementById(id);
const login = byId('login');
const loginForm = byId('login-form');
const workspace = byId('workspace');
const form = byId('note-form');
const searchForm = byId('search-form');
const editor = byId('editor');
const reader = byId('reader');
const readerTitle = byId('reader-title');
const memoryView = byId('memory-view');
const backButton = byId('back-to-results');
const narrowLayout = window.matchMedia('(max-width: 740px)');
const results = byId('results');
const resultStatus = byId('result-status');
const more = byId('more');
const memoryTab = byId('memory-tab');
const chatTab = byId('chat-tab');
const devicesTab = byId('devices-tab');
const documentsTab = byId('documents-tab');
const mcpToolsTab = byId('mcp-tools-tab');
const mcpToolsView = byId('mcp-tools-view');
const mcpToolsList = byId('mcp-tools-list');
const mcpToolsStatus = byId('mcp-tools-status');
const mcpToolsRetry = byId('mcp-tools-retry');
const notice = byId('notice');
const connectionStatus = byId('connection-status');
const labels = { perfil: 'Perfil profissional', projeto: 'Projeto', outro: 'Outra nota' };
const dates = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium' });

let generation = 0;
let selected;
let offset = 0;
let search = { query: '', category: '' };
let editorNote;
let editorBusy = false;
let returnTarget;
let sourceLink;
let listScroll = 0;
let resultRequest = 0;
let editRequest = 0;
let noticeTimer;
let mcpToolsRequest;
let sessionRestoreFailed = false;

async function request(path, options = {}) {
  const session = generation;
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { 'X-Sherlock-Panel': '1', ...options.headers },
  }).catch((error) => {
    if (session !== generation) throw new DOMException('Sessão encerrada.', 'AbortError');
    if (!(error instanceof TypeError)) throw error;
    throw new Error('Não foi possível conectar ao Sherlock. Confira a conexão e tente novamente.', { cause: error });
  });
  if (session !== generation) throw new DOMException('Sessão encerrada.', 'AbortError');
  if (!response.ok) {
    if (response.status === 401 && !workspace.hidden) lock();
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error || 'O serviço está indisponível.'), { status: response.status, headers: response.headers });
  }
  return response;
}

function showNotice(message) {
  window.clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 5500);
}

function renderNote(note) {
  selected = note;
  reader.hidden = !note;
  readerTitle.textContent = note?.title ?? '';
  byId('reader-category').textContent = note ? labels[note.category] : '';
  byId('reader-date').textContent = note ? `Atualizada em ${dates.format(new Date(note.updatedAt))}` : '';
  byId('reader-body').textContent = note?.body ?? '';
  const source = byId('reader-source');
  source.hidden = !note?.source;
  source.querySelector('dd').textContent = note?.source ?? '';
  for (const button of results.querySelectorAll('button')) {
    if (Number(button.dataset.id) === note?.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function setReading(active, fromChat = false) {
  memoryView.classList.toggle('reading', active);
  memoryView.classList.toggle('reading-source', fromChat);
  backButton.textContent = fromChat ? '← Voltar à conversa' : '← Voltar aos resultados';
}

function showNote(note, trigger, fromChat = false) {
  listScroll = window.scrollY;
  returnTarget = trigger;
  if (fromChat) sourceLink = trigger;
  renderNote(note);
  setReading(true, fromChat);
  readerTitle.focus({ preventScroll: true });
  if (fromChat || narrowLayout.matches) window.scrollTo(0, 0);
  else if (readerTitle.getBoundingClientRect().top < 0) reader.scrollIntoView();
}

function showEditor(note) {
  editorNote = note;
  form.reset();
  byId('editor-heading').textContent = note ? 'Editar nota' : 'Nova nota';
  byId('editor-error').textContent = '';
  byId('delete').hidden = !note;
  if (note) {
    byId('note-title').value = note.title;
    byId('note-category').value = note.category;
    byId('note-body').value = note.body;
    byId('note-source').value = note.source;
  }
  editor.showModal();
}

function lock() {
  chat.endSession();
  documents.clear();
  generation++;
  devices.clear();
  mcpToolsRequest?.abort();
  mcpToolsList.replaceChildren();
  resultRequest += 1;
  editRequest += 1;
  if (editor.open) editor.close();
  form.reset();
  editorNote = undefined;
  returnTarget = undefined;
  sourceLink = undefined;
  setReading(false);
  renderNote();
  results.replaceChildren();
  resultStatus.textContent = '';
  searchForm.reset();
  search = { query: '', category: '' };
  more.hidden = true;
  byId('workspace-nav').hidden = true;
  byId('actions').hidden = true;
  notice.hidden = true;
  workspace.hidden = true;
  login.hidden = false;
  byId('key').focus();
}

async function fetchNote(id, isCurrent = () => true) {
  const current = ++editRequest;
  const response = await request(`/notes/${id}`);
  const note = await response.json();
  if (current === editRequest && isCurrent()) return note;
}

const normalize = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const wordPattern = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

function appendHighlighted(element, text, terms) {
  let cursor = 0;
  for (const match of text.matchAll(wordPattern)) {
    if (!terms.has(normalize(match[0]))) continue;
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    element.append(text.slice(cursor, match.index), mark);
    cursor = match.index + match[0].length;
  }
  element.append(text.slice(cursor));
}

function preview(text, terms) {
  const content = text.replace(/\s+/gu, ' ');
  const match = [...content.matchAll(wordPattern)].find(([word]) => terms.has(normalize(word)));
  const start = Math.max(0, (match?.index ?? 0) - 30);
  const end = start + 190;
  return (start ? '…' : '') + content.slice(start, end).trim() + (end < content.length ? '…' : '');
}

function displayResults(notes, query) {
  const terms = new Set(normalize(query).match(wordPattern) ?? []);
  for (const note of notes) {
    const entry = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.id = note.id;
    button.addEventListener('click', () => run(button, async () => {
      const noteToRead = await fetchNote(note.id, () => button.isConnected && !memoryView.hidden);
      if (noteToRead) showNote(noteToRead, button);
    }));
    const category = document.createElement('span');
    category.className = 'note-category';
    category.textContent = labels[note.category];
    const title = document.createElement('strong');
    appendHighlighted(title, note.title, terms);
    const metadata = document.createElement('span');
    metadata.className = 'result-date';
    metadata.textContent = dates.format(new Date(note.updatedAt));
    button.append(category, title, metadata);
    if (note.excerpt) {
      const excerpt = document.createElement('span');
      excerpt.className = 'result-preview';
      appendHighlighted(excerpt, preview(note.excerpt, terms), terms);
      button.append(excerpt);
    }
    entry.append(button);
    results.append(entry);
  }
}

async function refresh(append = false, criteria = search) {
  const current = ++resultRequest;
  const { query, category } = criteria;
  const params = new URLSearchParams();
  if (category) params.set('category', category);
  if (append && !query) params.set('offset', String(offset));
  const response = query
    ? await request('/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, category: category || undefined }),
    })
    : await request(`/notes?${params}`);
  const notes = await response.json();
  if (current !== resultRequest) return;

  search = criteria;
  if (!append) {
    offset = 0;
    results.replaceChildren();
  }
  displayResults(notes, query);
  offset += notes.length;
  more.hidden = Boolean(query) || notes.length < 50;
  const unit = query ? 'trecho' : 'nota';
  resultStatus.textContent = offset
    ? `${offset} ${unit}${offset === 1 ? '' : 's'}`
    : query ? 'Nenhum trecho encontrado.' : 'Nenhuma nota nesta categoria.';
  if (selected && (memoryView.classList.contains('reading') || notes.some((note) => note.id === selected.id) || append)) {
    renderNote(selected);
  } else if (!append) {
    renderNote();
    if (notes.length) {
      try {
        const first = await fetchNote(notes[0].id, () => current === resultRequest);
        if (first) renderNote(first);
      } catch (error) {
        if (error.name !== 'AbortError' && current === resultRequest) showNotice(error.message);
      }
    }
  }
}

function applySearch() {
  setReading(false);
  return refresh(false, {
    query: byId('query').value.trim(),
    category: searchForm.elements.category.value,
  });
}

async function run(button, work, onError = (error) => showNotice(error.message)) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    if (error.name !== 'AbortError') onError(error);
  } finally {
    button.disabled = false;
  }
}

function openWorkspace() {
  sessionRestoreFailed = false;
  login.hidden = true;
  workspace.hidden = false;
  byId('actions').hidden = false;
  byId('workspace-nav').hidden = false;
  renderRoute();
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('key');
  byId('login-error').textContent = '';
  void run(event.submitter, async () => {
    await request('/session', { method: 'POST', headers: { Authorization: `Bearer ${input.value.trim()}` } });
    input.value = '';
    await refresh();
    openWorkspace();
    document.querySelector('.workspace-nav [aria-current="page"]').focus();
  }, (error) => {
    byId('login-error').textContent = error.message;
  });
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void run(event.submitter, applySearch);
});
searchForm.addEventListener('change', (event) => {
  if (event.target.name === 'category') void applySearch().catch((error) => {
    if (error.name !== 'AbortError') showNotice(error.message);
  });
});
more.addEventListener('click', () => void run(more, () => refresh(true)));
byId('new').addEventListener('click', () => showEditor());
byId('edit').addEventListener('click', () => showEditor(selected));
byId('cancel-edit').addEventListener('click', () => editor.close());
editor.addEventListener('cancel', (event) => {
  if (editorBusy) event.preventDefault();
});
backButton.addEventListener('click', () => {
  if (memoryView.classList.contains('reading-source')) {
    history.back();
    return;
  }
  setReading(false);
  const button = returnTarget?.isConnected ? returnTarget : results.querySelector('[aria-current="true"]');
  (button ?? byId('query')).focus({ preventScroll: true });
  window.scrollTo(0, listScroll);
});

byId('lock').addEventListener('click', (event) => {
  void run(event.currentTarget, async () => {
    await request('/session', { method: 'DELETE' });
    lock();
  });
});

async function changeNote(work) {
  if (editorBusy) return;
  editorBusy = true;
  const controls = form.querySelectorAll('input, textarea, select, button');
  for (const control of controls) control.disabled = true;
  byId('editor-error').textContent = '';
  try {
    await work();
  } catch (error) {
    if (error.name !== 'AbortError') {
      if (editor.open) byId('editor-error').textContent = error.message;
      else showNotice(error.message);
    }
  } finally {
    editorBusy = false;
    for (const control of controls) control.disabled = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const editing = editorNote;
  const payload = {
    title: byId('note-title').value,
    category: byId('note-category').value,
    body: byId('note-body').value,
    source: byId('note-source').value,
    version: editing?.version,
  };
  void changeNote(async () => {
    const response = await request(editing ? `/notes/${editing.id}` : '/notes', {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const saved = await response.json();
    if (!editor.open) return;
    ++editRequest;
    editor.close();
    if (editing) {
      renderNote(saved);
      readerTitle.focus({ preventScroll: true });
    } else {
      showNote(saved, byId('new'));
    }
    showNotice('Nota salva.');
    await refresh();
  });
});

byId('delete').addEventListener('click', () => {
  const note = editorNote;
  if (!note || !window.confirm(`Excluir “${note.title}” da base?`)) return;
  void changeNote(async () => {
    await request(`/notes/${note.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: note.version }),
    });
    if (!editor.open) return;
    ++editRequest;
    editor.close();
    renderNote();
    if (memoryView.classList.contains('reading-source')) history.back();
    else {
      setReading(false);
      byId('query').focus();
    }
    showNotice('Nota excluída.');
    await refresh();
  });
});

byId('export').addEventListener('click', (event) => {
  void run(event.currentTarget, async () => {
    const response = await request('/export');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'memoria-pessoal.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
});

async function loadMcpTools() {
  mcpToolsRequest?.abort();
  const controller = new AbortController();
  mcpToolsRequest = controller;
  mcpToolsList.replaceChildren();
  mcpToolsRetry.hidden = true;
  mcpToolsStatus.textContent = 'Carregando ferramentas…';
  try {
    const response = await request('/mcp/tools', { signal: controller.signal });
    const tools = await response.json();
    if (controller.signal.aborted) return;
    for (const tool of tools) {
      const item = document.createElement('li');
      item.className = 'card';
      const title = document.createElement('h2');
      title.textContent = tool.title ?? tool.name;
      const name = document.createElement('code');
      name.textContent = tool.name;
      const description = document.createElement('p');
      description.textContent = tool.description;
      item.append(title, name, description);
      if (tool.requiresWrite) {
        const access = document.createElement('small');
        access.textContent = 'Requer chave MCP com acesso de escrita';
        item.append(access);
      }
      mcpToolsList.append(item);
    }
    mcpToolsStatus.textContent = tools.length ? '' : 'Nenhuma ferramenta disponível.';
  } catch (error) {
    if (controller.signal.aborted || error.name === 'AbortError') return;
    mcpToolsStatus.textContent = 'Não foi possível carregar as ferramentas MCP.';
    mcpToolsRetry.hidden = false;
  } finally {
    if (mcpToolsRequest === controller) mcpToolsRequest = undefined;
  }
}

mcpToolsRetry.addEventListener('click', loadMcpTools);

function renderRoute() {
  const showChat = /^\/chat\/?$/i.test(location.pathname);
  const showDevices = /^\/dispositivos\/?$/i.test(location.pathname);
  const showMcpTools = /^\/mcp-tools\/?$/i.test(location.pathname);
  const showDocuments = /^\/documentos\/?$/i.test(location.pathname);
  const active = showChat ? chatTab : showDevices ? devicesTab : showMcpTools ? mcpToolsTab : showDocuments ? documentsTab : memoryTab;
  document.title = 'Sherlock · ' + (active === memoryTab ? 'Memória pessoal' : active.textContent);
  memoryView.hidden = active !== memoryTab;
  byId('chat-panel').hidden = !showChat;
  if (showChat) chat.updateControls();
  else {
    chat.restoreSize();
    chat.stopVoice();
  }
  setReading(false);
  byId('devices-view').hidden = !showDevices;
  mcpToolsView.hidden = !showMcpTools;
  byId('documents-view').hidden = !showDocuments;
  for (const tab of [memoryTab, chatTab, devicesTab, mcpToolsTab, documentsTab]) {
    if (tab === active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (showChat && !workspace.hidden) void chat.loadProviders();
  if (showDevices && !workspace.hidden) void devices.refresh();
  if (showMcpTools && !workspace.hidden) void loadMcpTools();
  else mcpToolsRequest?.abort();
  if (showDocuments && !workspace.hidden) void documents.refresh();
  else documents.clear();
}

function navigate(path, state = null) {
  ++editRequest;
  notice.hidden = true;
  if (location.pathname !== path || history.state?.sourceId) history.pushState(state, '', path);
  renderRoute();
}

const chat = createChat({
  request,
  dates,
  onOpenNote: async (id, link) => {
    const note = await fetchNote(id, () => !byId('chat-panel').hidden && link.isConnected);
    if (!note) return;
    navigate('/', { sourceId: id });
    showNote(note, link, true);
  },
});
const devices = createDevices({ request, lock });
const documents = createDocuments({ request, dates });
for (const link of [memoryTab, chatTab, devicesTab, mcpToolsTab, documentsTab]) {
  link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(link.pathname);
  });
}
window.addEventListener('popstate', () => {
  ++editRequest;
  renderRoute();
  if (sourceLink && !byId('chat-panel').hidden) {
    sourceLink.focus({ preventScroll: true });
  }
  const sourceId = history.state?.sourceId;
  if (sourceId && !workspace.hidden && !memoryView.hidden) {
    void fetchNote(sourceId).then((note) => {
      if (note) showNote(note, sourceLink, true);
    }).catch((error) => {
      if (error.name !== 'AbortError') showNotice(error.message);
    });
  }
});
renderRoute();

// Revalidate a visible tab after a remote logout, including when returning to it.
function checkSession() {
  if (workspace.hidden || document.hidden) return;
  if (!byId('devices-view').hidden) void devices.refresh();
  else void request('/session').catch(() => {});
}
document.addEventListener('visibilitychange', checkSession);
window.addEventListener('pageshow', (event) => { if (event.persisted) checkSession(); });
window.setInterval(checkSession, 60_000);

async function restoreSession() {
  const submit = loginForm.querySelector('button');
  if (submit.disabled) return;
  submit.disabled = true;
  byId('login-error').textContent = '';
  try {
    await refresh();
    openWorkspace();
  } catch (error) {
    sessionRestoreFailed = error.status === undefined || error.status >= 500;
    login.hidden = false;
    if (error.status !== 401) byId('login-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

function updateConnectionStatus() {
  connectionStatus.hidden = navigator.onLine;
}
window.addEventListener('offline', updateConnectionStatus);
window.addEventListener('online', () => {
  updateConnectionStatus();
  if (workspace.hidden && sessionRestoreFailed) void restoreSession();
  else checkSession();
});
updateConnectionStatus();

const chatInput = byId('chat-input');
const visualViewport = window.visualViewport;
function updateChatViewport() {
  const keyboardOpen = document.activeElement === chatInput && visualViewport?.scale === 1 &&
    document.documentElement.clientHeight - visualViewport.height > 100;
  document.body.classList.toggle('chat-keyboard-open', keyboardOpen);
  if (keyboardOpen) document.body.style.setProperty('--chat-viewport-height', `${visualViewport.height}px`);
  else document.body.style.removeProperty('--chat-viewport-height');
}
visualViewport?.addEventListener('resize', updateChatViewport);
chatInput.addEventListener('focus', updateChatViewport);
chatInput.addEventListener('blur', updateChatViewport);

void restoreSession();

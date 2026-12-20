const byId = (id) => document.getElementById(id);
const login = byId('login');
const loginForm = byId('login-form');
const workspace = byId('workspace');
const form = byId('note-form');
const results = byId('results');
const resultStatus = byId('result-status');
const more = byId('more');
const notice = byId('notice');
const labels = { perfil: 'Perfil profissional', projeto: 'Projeto', outro: 'Outra nota' };
const dates = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium' });

let token = '';
let selected;
let offset = 0;
let resultRequest = 0;
let editRequest = 0;
let noticeTimer;

async function request(path, options = {}) {
  const session = token;
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${session}`, ...options.headers },
  });
  if (session !== token) throw new DOMException('Sessão encerrada.', 'AbortError');
  if (!response.ok) {
    if (response.status === 401 && login.hidden) lock();
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error || 'O serviço está indisponível.');
  }
  return response;
}

function showNotice(message) {
  window.clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 5500);
}

function resetEditor() {
  editRequest += 1;
  selected = undefined;
  form.reset();
  byId('editor-heading').textContent = 'Nova nota';
  byId('delete').hidden = true;
}

function lock() {
  token = '';
  resultRequest += 1;
  resetEditor();
  results.replaceChildren();
  resultStatus.textContent = '';
  byId('search-form').reset();
  byId('actions').hidden = true;
  notice.hidden = true;
  workspace.hidden = true;
  login.hidden = false;
  byId('key').focus();
}

async function openNote(id) {
  const current = ++editRequest;
  const response = await request(`/notes/${id}`);
  const note = await response.json();
  if (current !== editRequest) return;
  selected = note;
  byId('editor-heading').textContent = 'Editar nota';
  byId('note-title').value = note.title;
  byId('note-category').value = note.category;
  byId('note-body').value = note.body;
  byId('note-source').value = note.source;
  byId('delete').hidden = false;
  byId('note-title').focus();
}

function displayResults(notes) {
  for (const note of notes) {
    const entry = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = note.title;
    button.addEventListener('click', () => run(button, () => openNote(note.id)));
    const metadata = document.createElement('p');
    metadata.textContent = [labels[note.category], dates.format(new Date(note.updatedAt)), note.source].filter(Boolean).join(' · ');
    entry.append(button, metadata);
    if (note.excerpt) {
      const excerpt = document.createElement('p');
      excerpt.textContent = note.excerpt.length > 420 ? `${note.excerpt.slice(0, 420)}…` : note.excerpt;
      entry.append(excerpt);
    }
    results.append(entry);
  }
}

async function refresh(append = false) {
  const current = ++resultRequest;
  const query = byId('query').value.trim();
  const category = byId('filter').value;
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

  if (!append) {
    offset = 0;
    results.replaceChildren();
  }
  displayResults(notes);
  offset += notes.length;
  more.hidden = Boolean(query) || notes.length < 50;
  resultStatus.textContent = notes.length
    ? `${offset} ${query ? 'trecho(s)' : 'nota(s)'}`
    : query ? 'Nenhum trecho encontrado.' : append ? 'Fim da lista.' : 'Nenhuma nota nesta categoria.';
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

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('key');
  token = input.value.trim();
  byId('login-error').textContent = '';
  void run(event.submitter, async () => {
    await refresh();
    input.value = '';
    login.hidden = true;
    workspace.hidden = false;
    byId('actions').hidden = false;
    byId('new').focus();
  }, (error) => {
    token = '';
    byId('login-error').textContent = error.message;
  });
});

byId('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void run(event.submitter, () => refresh());
});
byId('filter').addEventListener('change', () => void run(byId('filter'), () => refresh()));
more.addEventListener('click', () => void run(more, () => refresh(true)));
byId('new').addEventListener('click', () => {
  resetEditor();
  byId('note-title').focus();
});
byId('lock').addEventListener('click', lock);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const editing = selected;
  const current = editRequest;
  const payload = {
    title: byId('note-title').value,
    category: byId('note-category').value,
    body: byId('note-body').value,
    source: byId('note-source').value,
    version: editing?.version,
  };
  void run(event.submitter, async () => {
    const response = await request(editing ? `/notes/${editing.id}` : '/notes', {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const saved = await response.json();
    if (current === editRequest) {
      if (editing) selected = saved;
      else resetEditor();
    }
    showNotice('Nota salva.');
    await refresh();
  });
});

byId('delete').addEventListener('click', (event) => {
  const note = selected;
  if (!note || !window.confirm(`Excluir “${note.title}” da base?`)) return;
  const current = editRequest;
  void run(event.currentTarget, async () => {
    await request(`/notes/${note.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: note.version }),
    });
    if (current === editRequest) resetEditor();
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

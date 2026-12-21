import MarkdownIt from '/vendor/markdown-it.mjs';

export function createDocuments({ request, dates }) {
  const byId = (id) => document.getElementById(id);
  const view = byId('documents-view');
  const list = byId('documents-list');
  const reader = byId('document-reader');
  const status = byId('documents-status');
  const editor = byId('document-editor');
  const form = byId('document-form');
  const content = byId('document-content');
  const actionsTemplate = byId('document-row-actions');
  const markdown = new MarkdownIt({ html: false, breaks: true });
  markdown.validateLink = (url) => {
    try { return ['http:', 'https:'].includes(new URL(url, location.href).protocol); }
    catch { return false; }
  };
  markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
    tokens[index].attrSet('target', '_blank');
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, index, options);
  };
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) =>
    markdown.utils.escapeHtml(renderer.renderInlineAsText(tokens[index].children, options, env));
  let selected;
  let editing;
  let generation = 0;
  let viewGeneration = 0;

  function closeReader() {
    selected = undefined;
    reader.hidden = true;
    content.replaceChildren();
  }

  function clear() {
    generation++;
    viewGeneration++;
    closeReader();
    list.replaceChildren();
    status.textContent = '';
    if (editor.open) editor.close();
    form.reset();
    editing = undefined;
  }

  async function open(id) {
    const current = ++generation;
    try {
      const response = await request('/documents/' + id);
      const document = await response.json();
      if (current !== generation || view.hidden) return;
      selected = document;
      byId('document-title').textContent = document.title;
      byId('document-date').textContent = dates.format(new Date(document.createdAt));
      content.innerHTML = markdown.render(document.body);
      reader.hidden = false;
      status.textContent = '';
      for (const button of list.querySelectorAll('.document-link')) {
        if (button.dataset.id === String(id)) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
    } catch (error) {
      if (current === generation && error.name !== 'AbortError') status.textContent = error.message;
    }
  }

  async function refresh(preferredId = selected?.id) {
    const current = ++generation;
    status.textContent = 'Carregando documentos…';
    try {
      const response = await request('/documents');
      const documents = await response.json();
      if (current !== generation || view.hidden) return;
      list.replaceChildren();
      for (const entry of documents) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'document-link';
        button.dataset.id = entry.id;
        button.textContent = entry.title;
        button.addEventListener('click', () => void open(entry.id));
        const actions = actionsTemplate.content.cloneNode(true);
        const edit = actions.querySelector('.document-edit');
        const remove = actions.querySelector('.document-delete');
        edit.setAttribute('aria-label', 'Editar ' + entry.title);
        remove.setAttribute('aria-label', 'Excluir ' + entry.title);
        edit.addEventListener('click', () => void startEdit(entry.id, edit));
        remove.addEventListener('click', () => void removeDocument(entry, remove));
        item.append(button, actions);
        list.append(item);
      }
      status.textContent = documents.length ? '' : 'Nenhum documento salvo.';
      if (documents.some(({ id }) => id === preferredId)) await open(preferredId);
      else closeReader();
    } catch (error) {
      if (current === generation && error.name !== 'AbortError') status.textContent = error.message;
    }
  }

  function showEditor(entry) {
    editing = entry;
    form.reset();
    byId('document-editor-heading').textContent = entry ? 'Editar documento' : 'Novo documento';
    byId('document-name').value = entry?.title ?? '';
    byId('document-body').value = entry?.body ?? '';
    byId('document-error').textContent = '';
    editor.showModal();
    byId('document-name').focus();
  }

  async function startEdit(id, button) {
    const current = ++generation;
    button.disabled = true;
    try {
      const response = await request('/documents/' + id);
      const entry = await response.json();
      if (current === generation && !view.hidden && !editor.open) showEditor(entry);
    } catch (error) {
      if (current === generation && error.name !== 'AbortError') status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function removeDocument(entry, button) {
    if (!window.confirm(`Excluir “${entry.title}”?`)) return;
    const currentView = viewGeneration;
    button.disabled = true;
    try {
      await request('/documents/' + entry.id, { method: 'DELETE' });
      if (currentView !== viewGeneration || view.hidden) return;
      if (selected?.id === entry.id) closeReader();
      await refresh();
      if (currentView === viewGeneration && !view.hidden) {
        (list.querySelector('.document-link') ?? byId('document-new')).focus();
      }
    } catch (error) {
      if (currentView === viewGeneration && error.name !== 'AbortError') status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  byId('document-new').addEventListener('click', () => showEditor());
  byId('document-cancel').addEventListener('click', () => editor.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    if (button.disabled) return;
    const entry = editing;
    const currentView = viewGeneration;
    button.disabled = true;
    byId('document-error').textContent = '';
    try {
      const response = await request(entry ? '/documents/' + entry.id : '/documents', {
        method: entry ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: byId('document-name').value, body: byId('document-body').value }),
      });
      const saved = await response.json();
      if (currentView !== viewGeneration || view.hidden) return;
      if (editor.open && editing === entry) editor.close();
      await refresh(saved.id);
    } catch (error) {
      if (currentView === viewGeneration && editor.open && editing === entry && error.name !== 'AbortError') {
        byId('document-error').textContent = error.message;
      }
    } finally {
      button.disabled = false;
    }
  });
  byId('document-copy').addEventListener('click', async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.body);
      status.textContent = 'Conteúdo copiado.';
    } catch {
      status.textContent = 'Não foi possível copiar. Selecione o texto para copiá-lo.';
    }
  });
  byId('document-download').addEventListener('click', () => {
    if (!selected) return;
    const url = URL.createObjectURL(new Blob([selected.body], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (selected.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 140) || 'documento') + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  return { refresh, clear };
}

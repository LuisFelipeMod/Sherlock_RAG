const timestamps = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function deviceName(agent) {
  const browser = [
    [/Edg(?:e|A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
  ].find(([pattern]) => pattern.test(agent))?.[1] || 'Navegador';
  const platform = [
    [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'], [/Macintosh/, 'macOS'], [/Linux/, 'Linux'],
  ].find(([pattern]) => pattern.test(agent))?.[1];
  return platform ? `${browser} · ${platform}` : browser;
}

export function createDevices({ request, lock }) {
  const list = document.getElementById('device-list');
  const status = document.getElementById('device-status');
  let version = 0;

  function clear() {
    version++;
    list.replaceChildren();
    status.textContent = '';
  }

  async function refresh() {
    const current = ++version;
    try {
      const devices = await (await request('/devices')).json();
      if (current !== version) return;
      list.replaceChildren();
      status.textContent = devices.length === 1 ? '1 sessão ativa' : `${devices.length} sessões ativas`;
      for (const device of devices) {
        const item = document.createElement('li');
        item.className = 'card device';
        const info = document.createElement('div');
        const title = document.createElement('h2');
        title.textContent = deviceName(device.agent) + (device.current ? ' (este dispositivo)' : '');
        const key = document.createElement('p');
        key.textContent = device.key;
        const times = document.createElement('p');
        times.textContent = `Entrada em ${timestamps.format(device.createdAt)} · Última atividade em ${timestamps.format(device.lastSeen)} · Expira em ${timestamps.format(device.expiresAt)}`;
        info.append(title, key, times);
        const button = document.createElement('button');
        button.className = 'danger';
        button.type = 'button';
        button.textContent = 'Desconectar';
        button.setAttribute('aria-label', 'Desconectar ' + title.textContent);
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await request('/devices/' + device.id, { method: 'DELETE' });
            if (device.current) lock();
            else await refresh();
          } catch (error) {
            if (error.name !== 'AbortError') status.textContent = error.message;
            button.disabled = false;
          }
        });
        item.append(info, button);
        list.append(item);
      }
    } catch (error) {
      if (current === version && error.name !== 'AbortError') status.textContent = error.message;
    }
  }

  return { refresh, clear };
}

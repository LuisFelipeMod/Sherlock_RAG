async function showExample() {
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    if (!response.ok) return;
    document.querySelector('#mcp-example').textContent = JSON.stringify({
      mcpServers: { sherlock: { httpUrl: `${location.origin}/mcp`, headers: { Authorization: 'Bearer SUA_CHAVE' } } },
    }, null, 2);
    document.querySelector('#credentials-login').hidden = true;
    document.querySelector('#credentials').hidden = false;
  } catch {
    // Keep the sign-in prompt visible if the session cannot be checked.
  }
}

void showExample();

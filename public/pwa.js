const installButton = document.getElementById('install-app');
const installDialog = document.getElementById('install-dialog');
const standalone = window.matchMedia('(display-mode: standalone)');
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
let installPrompt;

function updateInstallButton() {
  installButton.hidden = standalone.matches || navigator.standalone || !(appleMobile || installPrompt);
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  updateInstallButton();
});

window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  installButton.hidden = true;
});

standalone.addEventListener('change', updateInstallButton);
installButton.addEventListener('click', async () => {
  if (!installPrompt) {
    if (appleMobile) installDialog.showModal();
    return;
  }
  const prompt = installPrompt;
  installPrompt = undefined;
  updateInstallButton();
  await prompt.prompt().catch((error) => console.warn('Instalação indisponível:', error.name));
});
updateInstallButton();

if (window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch((error) => {
    console.warn('A tela offline do Sherlock está indisponível:', error.name);
  });
}

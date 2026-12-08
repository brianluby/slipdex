// Polls the desktop shell for Studio startup state. On success the shell navigates this
// window to Studio itself; on failure this page shows setup steps and a Retry button.
const invoke = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;

const TITLES = {
  'node-missing': 'Node.js 22.13 or newer is required',
  'slipdex-missing': 'Slipdex is not installed',
  'launch-failed': 'Slipdex Studio could not start',
};

const $ = (id) => document.getElementById(id);

function showFailure(status) {
  const error = status.error || { kind: 'launch-failed', detail: 'Unknown startup error.' };
  $('failure-title').textContent = TITLES[error.kind] || TITLES['launch-failed'];
  $('failure-detail').textContent = error.detail;
  $('node-url').textContent = status.nodeDownloadUrl;
  $('install-command').textContent = status.installCommand;
  $('loading').hidden = true;
  $('failure').hidden = false;
  $('retry').disabled = false;
  $('retry').focus();
}

function showLoading() {
  $('failure').hidden = true;
  $('loading').hidden = false;
}

async function poll() {
  if (!invoke) {
    showFailure({
      error: { kind: 'launch-failed', detail: 'The desktop runtime bridge is unavailable.' },
      nodeDownloadUrl: 'https://nodejs.org',
      installCommand: $('install-command').textContent,
    });
    return;
  }
  try {
    const status = await invoke('get_startup_status');
    if (status.state === 'failed') {
      showFailure(status);
      return;
    }
    showLoading();
  } catch (err) {
    showFailure({
      error: { kind: 'launch-failed', detail: String(err) },
      nodeDownloadUrl: 'https://nodejs.org',
      installCommand: $('install-command').textContent,
    });
    return;
  }
  setTimeout(poll, 400);
}

$('retry').addEventListener('click', async () => {
  $('retry').disabled = true;
  showLoading();
  try {
    await invoke('retry_startup');
  } finally {
    setTimeout(poll, 400);
  }
});

$('copy-command').addEventListener('click', async () => {
  const button = $('copy-command');
  try {
    await navigator.clipboard.writeText($('install-command').textContent);
    button.textContent = 'Copied';
  } catch {
    // Clipboard access can be denied; the command text stays selectable instead.
    window.getSelection().selectAllChildren($('install-command'));
    button.textContent = 'Selected';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 1600);
});

poll();

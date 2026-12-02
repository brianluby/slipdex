(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const kinds = ['fact', 'gotcha', 'decision', 'preference', 'pattern', 'wisdom'];
  const tiers = ['open', 'gated', 'encrypted'];
  const modes = ['read-write', 'on-demand'];
  const fields = ['name', 'role', 'routine', 'focus', 'email', 'age', 'timezone', 'location', 'handles', 'languages', 'hardware'];
  const fieldLabel = key => t('identity.field.' + key);
  const harnesses = ['antigravity', 'codex', 'claude-code', 'opencode'];
  const adapters = ['obsidian', 'opencode', 'antigravity', 'claude-memory', 'codex', 'cursor', 'mcp-memory', 'native-jsonl'];
  const edgeKinds = ['supersedes', 'contradicts', 'relates_to', 'derived_from', 'blocks'];
  const workbenches = [
    ['constellation', 'atlas'],
    ['slips', 'slips'],
    ['identity', 'identity'],
    ['vaults', 'lock'],
    ['sessions', 'fork'],
    ['hygiene', 'health'],
    ['settings', 'settings'],
  ];
  const paths = {
    atlas: 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4',
    slips: 'M5 5h14v15H5zM8 2h8M8 9h8m-8 4h8m-8 4h5',
    identity: 'M3 5h18v14H3zM13 9h5m-5 5h5M6 15c0-3 5-3 5 0m-1-5a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 1 1 2.8 0',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
    fork: 'M6 5v14M6 15c0-5 12 0 12-9M4 4h4v4H4zm12 0h4v4h-4zM4 17h4v4H4z',
    settings: 'M9 3h6l.5 2.5 2 .9 2.1-.9 2.1 3.7-1.8 1.6v2.4l1.8 1.6-2.1 3.7-2.1-.9-2 .9L15 21H9l-.5-2.5-2-.9-2.1.9-2.1-3.7 1.8-1.6v-2.4L2.3 9.2l2.1-3.7 2.1.9 2-.9L9 3Zm6 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    health: 'M3 12h4l3-7 4 14 3-7h4',
    add: 'M12 5v14M5 12h14',
    copy: 'M9 9h11v12H9zM15 5V3H4v12h2',
    download: 'M12 3v11m-4-4 4 4 4-4M5 15v5h14v-5',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19',
    moon: 'M20.9 13.4A8.9 8.9 0 0 1 10.6 3a9 9 0 1 0 10.3 10.4Z',
  };
  let fmt = new Intl.NumberFormat('en');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const all = (value) => Array.isArray(value) ? value : [];
  const fold = (value) => String(value ?? '').toLocaleLowerCase('en').replace(/ı/g, 'i').normalize('NFKD').replace(/\p{M}/gu, '');
  const clean = (value) => String(value ?? '').trim();
  const words = (value) => [...new Set(fold(value).match(/[\p{L}\p{N}]+/gu) || [])];
  const unique = (values) => [...new Set(values.filter(Boolean))];
  const tagsOf = (value) => Array.isArray(value) ? value.map(String) : unique(clean(value).split(/[,;\s]+/));
  const titleOf = (slip) => slip.title || slip.label || 'Slip #' + slip.id;
  const revOf = (slip) => Number(slip.headRev ?? slip.rev ?? slip.head_rev) || 1;
  const vaultOf = (slip) => slip.vault || 'engineering';
  const keyOf = (slip) => vaultOf(slip) + ':' + slip.id;
  const flag = (slip, camel, snake) => Boolean(slip[camel] ?? slip[snake]);
  const pathPart = (part) => encodeURIComponent(String(part));
  const slipPath = (slip) => '/slips/' + pathPart(vaultOf(slip)) + '/' + pathPart(slip.id);
  const emptyGraph = () => ({ nodes: [], edges: [], clusters: [], highlightedIds: [] });

  let sessionToken = null;
  let mode = 'opening';
  let state = {};
  let active = 'constellation';
  let localId = 0;
  let pack = null;
  let sealedEntries = null;
  let sealedEpoch = 0;
  let staticJournal = [];
  let staticPassphraseDigest = '';
  let toastTimer;
  let leaseTimers = [];
  let leaseClock;
  let graphFilter = { domain: '', kind: '' };
  let graphFilterIndex = -1;
  let slipFilters = { vault: 'engineering', state: 'active', kind: '', domain: '', tag: '', q: '' };
  let slipItems = [];
  let slipCursor = null;
  let slipDetails = null;
  let selectedSlip = null;
  let revision = null;
  let slipQueryVersion = 0;
  let slipDetailVersion = 0;
  let slipSearchTimer;
  let slipTagList;
  let sessionFilter = '';
  let timeline = null;
  let timelineVersion = 0;
  let bridgeReport = null;

  const graphDefaults = Object.freeze({ orbStyle: 'glass', nodeScale: 1, repulsion: 185, linkForce: 0.78,
    labelDensity: 1, haloScale: 1, showHalos: true, showArrows: true });
  const prefKey = 'slipdex.studio.preferences';
  function readPrefs() {
    try {
      const value = JSON.parse(localStorage.getItem(prefKey));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }
    catch { return {}; }
  }
  const preferences = readPrefs();
  let uiLang = preferences.uiLanguage === 'tr' ? 'tr' : 'en';
  function normalizedGraphPrefs(value = {}) {
    const prefs = { ...graphDefaults };
    if (['glass', 'minimal', 'rings'].includes(value?.orbStyle)) prefs.orbStyle = value.orbStyle;
    for (const [key, min, max] of [['nodeScale', .6, 1.8], ['repulsion', 40, 260], ['linkForce', .2, 2], ['labelDensity', 0, 2], ['haloScale', .4, 2.2]]) {
      if (Number.isFinite(value?.[key])) prefs[key] = Math.max(min, Math.min(max, value[key]));
    }
    for (const key of ['showHalos', 'showArrows']) if (typeof value?.[key] === 'boolean') prefs[key] = value[key];
    return prefs;
  }
  let graphPrefs = normalizedGraphPrefs(preferences.graphPrefs);
  let pendingSettings = {};
  let savingSettings = false;
  let settingsTimer;
  let cleanReport;
  let sourceReport;
  let doctorReport;
  const t = (key, vars) => window.__SLIPDEX_I18N__.t(uiLang, key, vars);
  const localText = (en, tr) => uiLang === 'tr' ? tr : en;
  const motionReduced = () => preferences.reducedMotion ?? reduced.matches;
  function rememberPrefs(update, remote = false) {
    Object.assign(preferences, update);
    try { localStorage.setItem(prefKey, JSON.stringify(preferences)); }
    catch { notify(localText('Settings apply to this tab only.', 'Ayarlar yalnızca bu sekmede geçerli.')); }
    if (remote && mode === 'live') {
      Object.assign(pendingSettings, update);
      clearTimeout(settingsTimer);
      if (update.graphPrefs) settingsTimer = setTimeout(flushSettings, 220);
      else void flushSettings();
    }
  }

  async function flushSettings(keepalive = false) {
    if (savingSettings || !Object.keys(pendingSettings).length) return;
    const patch = pendingSettings;
    pendingSettings = {};
    savingSettings = true;
    try { await api('/settings', { method: 'PATCH', body: patch, keepalive }); }
    catch (error) { notify(error.message); }
    finally {
      savingSettings = false;
      if (Object.keys(pendingSettings).length) void flushSettings();
    }
  }

  function renderLanguageSwitcher() {
    const langBox = $('lang-switcher');
    if (!langBox) return;
    const supported = Array.isArray(window.__SLIPDEX_I18N__?.supported) && window.__SLIPDEX_I18N__.supported.length
      ? window.__SLIPDEX_I18N__.supported
      : ['en', 'tr'];
    const activeCode = supported.includes(uiLang) ? uiLang : supported[0];
    const others = supported.filter((code) => code !== activeCode);
    const makeBtn = (code, isCurrent) => el('button', {
      type: 'button',
      className: isCurrent ? 'lang-current' : '',
      lang: code,
      text: code.toUpperCase(),
      'data-language': code,
      'aria-pressed': String(isCurrent),
      onclick: (event) => {
        event.stopPropagation();
        const isOpen = langBox.dataset.open === 'true';
        if (isCurrent && !isOpen) {
          delete langBox.dataset.picked;
          langBox.dataset.open = 'true';
          return;
        }
        if (!isCurrent) setLanguage(code);
        langBox.dataset.open = 'false';
        langBox.dataset.picked = 'true';
        event.currentTarget.blur();
      },
    });
    langBox.replaceChildren(
      makeBtn(activeCode, true),
      el('span', { className: 'lang-tray' }, [
        el('span', { className: 'lang-tray-inner' }, others.map((code) => makeBtn(code, false))),
      ]),
    );
  }

  function applyAppearance() {
    const root = document.documentElement;
    root.lang = uiLang;
    fmt = new Intl.NumberFormat(uiLang);
    root.dataset.theme = preferences.theme === 'dark' ? 'dark' : 'light';
    root.dataset.reducedMotion = String(motionReduced());
    const collapsed = Boolean(preferences.compactSidebar);
    document.querySelector('.studio').dataset.collapsed = $('rail').dataset.collapsed = String(collapsed);
    const label = t(collapsed ? 'masthead.expandSidebar' : 'masthead.collapseSidebar');
    $('rail-toggle').title = label + ' [';
    $('rail-toggle').setAttribute('aria-label', label);
    $('rail-toggle').setAttribute('aria-expanded', String(!collapsed));
    renderLanguageSwitcher();
    const dark = root.dataset.theme === 'dark';
    $('theme-button').setAttribute('aria-label', t(dark ? 'masthead.switchLight' : 'masthead.switchDark'));
    $('theme-button').setAttribute('aria-pressed', String(dark));
    $('theme-button').replaceChildren(icon(dark ? 'sun' : 'moon', 18));
    graphColors = null;
    requestGraph();
  }

  function translateShell() {
    document.title = localText(
      'Slipdex Studio | Local Agent Memory & Lineage Atlas',
      'Slipdex Stüdyo | Yerel Ajan Belleği ve Soy Ağacı Atlası'
    );
    for (const item of document.querySelectorAll('[data-i18n]')) item.textContent = t(item.dataset.i18n);
    for (const item of document.querySelectorAll('[data-i18n-aria]')) item.setAttribute('aria-label', t(item.dataset.i18nAria));
    for (const item of document.querySelectorAll('[data-i18n-placeholder]')) item.placeholder = t(item.dataset.i18nPlaceholder);
    applyAppearance();
    buildNav();
    renderBudget();
    modeChrome();
    $('toast').hidden = true;
    renderGraphSettings();
    renderPack();
    renderReadout();
    for (const [selector, en, tr] of [
      ['#rail','Studio sidebar','Stüdyo kenar çubuğu'], ['#navigation','Studio workbenches','Stüdyo çalışma alanları'],
      ['#atlas-stats','Lineage totals','Harita toplamları'], ['#graph-filters','Graph filters','Harita filtreleri'],
      ['.graph-tools','Map controls','Harita denetimleri'], ['#graph-readout','Selected slip','Seçili kayıt'],
      ['.edge-key','Lineage legend','Bağlantı türleri'],
      ['#lineage','Interactive lineage map. Arrow keys select slips, Enter opens a slip, plus and minus zoom.',
        'Etkileşimli harita. Ok tuşlarıyla kayıt seçin, Enter ile açın, artı ve eksiyle yakınlaştırın.'],
    ]) document.querySelector(selector).setAttribute('aria-label', localText(en, tr));
    navigate(active);
  }

  function setLanguage(lang) {
    uiLang = lang === 'tr' ? 'tr' : 'en';
    rememberPrefs({ uiLanguage: uiLang }, true);
    translateShell();
  }

  function setCompact(value) {
    rememberPrefs({ compactSidebar: value });
    applyAppearance();
    if (active === 'settings') renderSettings();
  }

  function el(tag, attrs = {}, children = [], ns = null) {
    const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'className') node.setAttribute('class', value);
      else if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value);
      else if (name === 'text') node.textContent = value;
      else if (name === 'value' && !ns) continue;
      else node.setAttribute(name, value === true ? '' : String(value));
    }
    if (!ns && attrs.value != null) node.value = attrs.value;
    for (const child of (Array.isArray(children) ? children : [children]).flat()) {
      if (child instanceof Node) node.append(child);
      else if (child != null && child !== false) node.append(document.createTextNode(String(child)));
    }
    return node;
  }

  function svg(tag, attrs, children) {
    return el(tag, attrs, children, NS);
  }

  function icon(key, size = 17) {
    return svg('svg', { className: 'icon', viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true' }, [
      svg('path', { d: paths[key] }),
    ]);
  }

  const text = (value, className = '') => el('p', { className, text: value });
  const mono = (value) => el('span', { className: 'technical', text: value });
  const badge = (value, type = '') => el('span', { className: 'badge ' + type, text: value });
  const empty = (value) => text(value, 'empty');
  const preview = (value, label) => el('pre', { className: 'preview', tabindex: '0', role: 'region', 'aria-label': label, text: value });

  function notify(message) {
    clearTimeout(toastTimer);
    $('toast').hidden = false;
    $('toast').textContent = message;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
  }

  function button(label, fn, options = {}) {
    return el('button', {
      type: 'button', className: 'button ' + (options.className || ''), disabled: options.disabled,
      'aria-label': options.ariaLabel,
      'aria-pressed': options.pressed === undefined ? undefined : String(options.pressed), onclick: fn,
    }, [options.icon && icon(options.icon, 15), label]);
  }

  function action(label, fn, options) {
    return button(label, async (event) => {
      const control = event.currentTarget;
      control.disabled = true;
      try {
        await fn();
      } catch (error) {
        notify(error.message);
      } finally {
        control.disabled = false;
      }
    }, options);
  }

  function heading(id, category, title, description, control) {
    return el('header', { className: 'bench-heading' }, [
      el('div', {}, [el('p', { className: 'eyebrow path-label' }, [el('span', { 'aria-hidden': 'true' }), category]),
        el('h1', { id: id + '-title', text: title }), text(description, 'subtitle')]),
      control,
    ]);
  }

  function panel(title, children, symbol) {
    return el('section', { className: 'panel' }, [
      el('header', { className: 'panel-heading' }, el('div', { className: 'panel-title' }, [
        symbol && icon(symbol), el('h2', { text: title }),
      ])),
      el('div', { className: 'panel-body stack' }, children),
    ]);
  }

  function field(label, control, full = false) {
    return el('label', { className: 'field' + (full ? ' span-all' : '') }, [label, control]);
  }

  const input = (name, value = '', attrs = {}) => el('input', { type: 'text', name, value, ...attrs });

  function area(name, value = '', attrs = {}) {
    return el('textarea', { name, rows: 3, value, ...attrs });
  }

  const enumLabels = { active: 'etkin', archived: 'arşivlenmiş', superseded: 'değiştirilmiş', fact: 'bilgi', gotcha: 'tuzak',
    decision: 'karar', preference: 'tercih', pattern: 'örüntü', wisdom: 'deneyim', open: 'açık', gated: 'izinli',
    encrypted: 'şifreli', 'read-write': 'okuma ve yazma', 'on-demand': 'isteğe bağlı', read: 'okuma',
    blocks: 'engeller', supersedes: 'yerine geçer', contradicts: 'çelişir', relates_to: 'ilişkili', derived_from: 'türetilmiş' };
  const enumLabel = value => uiLang === 'tr' && Object.hasOwn(enumLabels, value) ? enumLabels[value] : value;

  function select(name, options, current, attrs = {}) {
    const node = el('select', { name, ...attrs }, options.map((item) => {
      const [value, label] = Array.isArray(item) ? item : [item, item];
      return el('option', { value, text: ['state','kind','graph-kind','mode','tier','scope'].includes(name) ? enumLabel(label) : label });
    }));
    node.value = current ?? options[0]?.[0] ?? '';
    return node;
  }

  function check(name, label, checked, options = {}) {
    const control = el('input', {
      type: 'checkbox', name, checked, role: options.switch ? 'switch' : undefined,
      disabled: options.disabled, 'aria-label': options.ariaLabel, onchange: options.change,
    });
    return el('label', { className: options.switch ? 'switch' : 'check' }, [control, label]);
  }

  function form(children, onSubmit, submitLabel, options = {}) {
    const errorNode = el('p', { className: 'form-error span-all', role: 'alert', hidden: true });
    const submit = el('button', { className: 'button primary span-all', type: 'submit', text: submitLabel });
    return el('form', { className: options.className || 'form-grid', onsubmit: async (event) => {
      event.preventDefault();
      const node = event.currentTarget;
      if (submit.disabled) return;
      const values = new FormData(node);
      submit.disabled = true;
      errorNode.hidden = true;
      try {
        await onSubmit(values, node, submit);
      } catch (error) {
        errorNode.textContent = error.message;
        errorNode.hidden = false;
      } finally {
        submit.disabled = false;
      }
    } }, [...children, submit, errorNode]);
  }

  function modal(title, content) {
    $('dialog-title').textContent = title;
    $('dialog-content').replaceChildren(content);
    if (!$('dialog').open) $('dialog').showModal();
  }

  function closeModal() {
    if ($('dialog').open) $('dialog').close();
  }

  async function api(path, methodOrOpts = 'GET', body, signal) {
    let method = methodOrOpts;
    let rawBody;
    if (methodOrOpts && typeof methodOrOpts === 'object') {
      method = methodOrOpts.method || 'GET';
      signal = methodOrOpts.signal || signal;
      if (typeof methodOrOpts.body === 'string') rawBody = methodOrOpts.body;
      else if (methodOrOpts.body !== undefined) body = methodOrOpts.body;
    }
    const isExchange = path === '/session/exchange' || path === '/api/v1/session/exchange';
    if (!isExchange && mode !== 'live') throw new Error(localText("Open an authenticated Studio to use this operation.", "Bu işlem için kimliği doğrulanmış bir Studio oturumu açın."));
    const headers = { Accept: 'application/json' };
    if (sessionToken) headers.Authorization = 'Bearer ' + sessionToken;
    if (rawBody !== undefined || body !== undefined) headers['Content-Type'] = 'application/json';
    const targetPath = path.startsWith('/api/') ? path : '/api/v1' + path;
    const response = await fetch(targetPath, {
      method, headers, signal, keepalive: methodOrOpts?.keepalive === true, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body)),
    });
    const data = await response.json();
    if (!response.ok) {
      const details = all(data.errors).map((item) => item.detail).filter(Boolean).join(' ');
      throw Object.assign(new Error(details || data.detail || 'Studio request failed (' + response.status + ').'), { status: response.status });
    }
    return data;
  }

  const qs = (values) => {
    const valuesPresent = Object.entries(values).filter(([, value]) => value !== '' && value != null);
    return valuesPresent.length ? '?' + new URLSearchParams(valuesPresent) : '';
  };

  function download(filename, value, mime = 'text/plain') {
    const url = URL.createObjectURL(new Blob([value], { type: mime + ';charset=utf-8' }));
    const link = el('a', { href: url, download: filename, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copy(value) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const snapshot = el('textarea', { className: 'clipboard-snapshot', value, readonly: true, 'aria-label': localText('Text to copy', 'Kopyalanacak metin') });
      const previous = document.activeElement;
      ($('dialog').open ? $('dialog-content') : document.body).append(snapshot);
      snapshot.select();
      const copied = document.execCommand('copy');
      snapshot.remove();
      previous?.focus();
      if (!copied) throw new Error(t('masthead.clipboardUnavailable'));
    }
    notify(t('pack.copied'));
  }

  function meter(segments, label, height = 12) {
    let x = 0;
    return svg('svg', { className: 'meter icon', viewBox: '0 0 400 12', width: 400, height, preserveAspectRatio: 'none', role: 'img', 'aria-label': label }, [
      svg('rect', { x: 0, width: 400, height: 12, className: 'meter-track' }),
      ...segments.map(([fraction, className]) => {
        const width = Math.max(0, Math.min(400 - x, (Number(fraction) || 0) * 400));
        const bar = svg('rect', { x, width, height: 12, className });
        x += width;
        return bar;
      }),
    ]);
  }

  function vaultNames() {
    return unique(['engineering', ...all(state.vaults).filter((vault) => vault.mode !== 'write-only' && vault.storeKind !== 'sealed').map((vault) => vault.name)]);
  }

  function graphData() {
    return state.graph || emptyGraph();
  }

  function modeChrome() {
    const labels = { opening: t('masthead.openingWorkspace'), live: t('masthead.localSession'), static: t('masthead.staticDemo'), unavailable: t('masthead.disconnected') };
    $('mode-label').textContent = labels[mode];
    $('mode-signal').parentElement.title = labels[mode];
    $('mode-signal').dataset.mode = mode;
    $('release').textContent = 'v' + (state.version || '0.4.3');
    $('rail-format').textContent = state.storeFormat ? 'Store ' + state.storeFormat : 'Studio';
    $('privacy-banner').hidden = !state.offTheRecord;
  }

  function drawer(open, restore = false) {
    const mobile = window.innerWidth <= 899;
    const isOpen = Boolean(open && mobile);
    $('rail').dataset.open = String(isOpen);
    $('drawer-shade').hidden = !isOpen;
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.inert = isOpen;
    $('menu-button').setAttribute('aria-expanded', String(isOpen));
    $('menu-button').setAttribute('aria-label', isOpen ? t('masthead.closeNav') : t('masthead.openNav'));
    if (isOpen) $('navigation').querySelector('[aria-current="page"]')?.focus();
    if (restore) $('menu-button').focus();
  }

  function buildNav() {
    $('navigation').replaceChildren(...workbenches.map(([id, symbol]) => el('button', {
      title: t('nav.' + id), 'aria-label': t('nav.' + id), className: 'nav-button', type: 'button', 'data-bench': id, onclick: () => navigate(id, true),
    }, [icon(symbol, 16), el('span', { className: 'nav-label', text: t('nav.' + id) })])));
  }

  function navigate(id, focus = false) {
    if (!workbenches.some(([bench]) => bench === id)) return;
    if (active === 'vaults' && id !== active) {
      clearTimeout(leaseClock);
      lockJournal(false);
    }
    if (id !== 'constellation') toggleGraphSettings(false);
    active = id;
    const hasPendingLaunchCode = new URLSearchParams(location.hash.slice(1)).has('code');
    if (location.protocol.startsWith('http') && !hasPendingLaunchCode && location.hash !== '#' + id) {
      history.replaceState(null, '', location.pathname + location.search + '#' + id);
    }
    for (const [key] of workbenches) {
      $(key).hidden = key !== id;
      const nav = $('navigation').querySelector('[data-bench="' + key + '"]');
      if (key === id) nav.setAttribute('aria-current', 'page');
      else nav.removeAttribute('aria-current');
    }
    drawer(false);
    renderActive();
    if (focus) {
      $(id + '-title')?.setAttribute('tabindex', '-1');
      $(id + '-title')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  function renderActive() {
    if (active === 'constellation') {
      renderAtlas();
      requestGraph();
    } else if (active === 'slips') renderSlips();
    else if (active === 'identity') renderIdentity();
    else if (active === 'vaults') renderVaults();
    else if (active === 'sessions') renderSessions();
    else if (active === 'hygiene') { renderHygiene(); void discoverSources(); }
    else if (active === 'settings') renderSettings();
  }

  function toggleTheme() {
    rememberPrefs({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });
    applyAppearance();
    if (active === 'settings') renderSettings();
  }

  async function hydrate() {
    const [bootstrap, graph, slips, proposals, sessions, hygiene, initialPack] = await Promise.all([
      api('/bootstrap'),
      api('/graph'),
      api('/slips?vault=engineering'),
      api('/proposals'),
      api('/sessions'),
      api('/hygiene'),
      api('/context-pack?query=SQLite+WAL+security+OKLCH&budget=1200').catch(() => null),
    ]);
    state = { ...bootstrap, graph, proposals: proposals.proposals, sessions: sessions.sessions, hygiene };
    slipItems = all(slips.items);
    slipCursor = slips.nextCursor;
    if (initialPack && !pack) {
      pack = initialPack;
      if (!$('pack-query').value) $('pack-query').value = 'SQLite WAL security OKLCH';
    }
  }

  async function bootstrap() {
    const search = new URLSearchParams(location.search);
    const hash = new URLSearchParams(location.hash.slice(1));
    const hasCode = search.has('code') || hash.has('code');
    const code = search.get('code') || hash.get('code');
    if (hasCode) {
      search.delete('code');
      hash.delete('code');
      const nextSearch = search.toString();
      const nextHash = hash.toString();
      history.replaceState(
        null,
        '',
        location.pathname + (nextSearch ? '?' + nextSearch : '') + (nextHash ? '#' + nextHash : '')
      );
    }
    try {
      if (hasCode) {
        try {
          const exchange = await api('/session/exchange', 'POST', { code });
          if (typeof exchange.token !== 'string' || !exchange.token) throw new Error(localText("The launch code did not establish a session.", "Başlatma koduyla oturum açılamadı."));
          sessionToken = exchange.token;
          mode = 'live';
          await hydrate();
        } catch (error) {
          if (location.protocol !== 'http:' && location.protocol !== 'https:') throw error;
          sessionToken = null;
          mode = 'live';
          await hydrate();
        }
      } else {
        const isDataset = (data) => data && typeof data === 'object' && !Array.isArray(data);
        const exported = window.__SLIPDEX_STATIC_DATA__;
        const fallback = new URLSearchParams(location.search).get('demo') === '1' && window.__SLIPDEX_DEMO_FALLBACK__;
        const source = isDataset(exported) ? exported : fallback;
        let resumedLive = false;
        if (!isDataset(source) && location.protocol.startsWith('http')) {
          try {
            mode = 'live';
            await hydrate();
            resumedLive = true;
          } catch {
            mode = 'opening';
          }
        }
        if (!resumedLive) {
        if (!isDataset(source)) throw new Error(localText("Open Studio from a fresh Slipdex launch link or load a static export.", "Studio’yu yeni bir Slipdex başlatma bağlantısıyla açın veya statik dışa aktarımı yükleyin."));
        state = structuredClone(source);
        if (state.demo && all(state.discoveredSources).some(item => item.id === 'obsidian-demo')) {
          for (const [format, label, path] of [
            ['cursor', 'Cursor', '~/.cursor/rules'], ['opencode', 'OpenCode', '~/.config/opencode/AGENTS.md'],
            ['antigravity', 'Antigravity', '~/.gemini/GEMINI.md'], ['mcp-memory', 'MCP Memory', '~/.mcp/memory.json'],
          ]) {
            if (!state.discoveredSources.some(item => item.format === format)) {
              state.discoveredSources.push({ id: 'demo-' + format, tool: format, format, label, path, recommendedVault: 'engineering' });
            }
          }
        }
        mode = 'static';
        state.profile ||= {};
        state.graph ||= emptyGraph();
        state.slipsByVault ||= {};
        state.detailsByKey ||= {};
        state.proposals = all(state.proposals);
        state.leases = all(state.leases);
        slipItems = listStaticSlips();
        pack = state.sampleContextPack || null;
        if (pack?.query) $('pack-query').value = pack.query;
        if (pack?.budgetTokens >= 200 && pack.budgetTokens <= 4000) $('pack-budget').value = pack.budgetTokens;
        if (state.demo && state.sealedStatus?.initialized) {
          staticJournal = all(state.sealedEntries).length ? state.sealedEntries : [await demoJournalEntry()];
          delete state.sealedEntries;
        }
        }
      }
    } catch (error) {
      mode = 'unavailable';
      sessionToken = null;
      $('boot-status').hidden = false;
      $('boot-status').textContent = error.message;
    }
    const config = state.settings || {};
    const effective = mode === 'live' ? { ...preferences, ...config } : { ...config, ...preferences };
    uiLang = effective.uiLanguage === 'tr' ? 'tr' : 'en';
    graphPrefs = normalizedGraphPrefs(effective.graphPrefs);
    preferences.memoryLanguage = effective.memoryLanguage || 'en';
    preferences.packAutoSync = effective.packAutoSync !== false;
    const initialBench = location.hash.replace(/^#/, '').split('&')[0];
    if (workbenches.some(([bench]) => bench === initialBench)) active = initialBench;
    if (location.protocol.startsWith('http') && location.hash !== '#' + active) {
      history.replaceState(null, '', location.pathname + location.search + '#' + active);
    }
    if (state.graph) state.graph = normalizeGraph(state.graph);
    translateShell();
    rebuildGraph();
  }


  const packParts = [
    ['pack.legendSharedProfile', 'meter-profile', 'sharedProfile'],
    ['pack.legendPreferences', 'meter-preferences', 'preferences'],
    ['pack.legendGotchas', 'meter-gotchas', 'gotchas'],
    ['pack.legendDecisions', 'meter-decisions', 'decisionsAndPatterns'],
  ];
  const tokenEstimate = (value) => Math.ceil(Array.from(String(value || '')).length / 4);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const domainOf = (slip) => slip.domain || 'general';
  const sectionOf = (slip) => ({ preference: 'preferences', gotcha: 'gotchas' })[slip.kind] || 'decisionsAndPatterns';
  const digest = async (value) => {
    const bytes = new TextEncoder().encode(value);
    const output = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(output, (byte) => byte.toString(16).padStart(2, '0')).join('');
  };

  function staticSlips() {
    return Object.entries(state.slipsByVault || {}).flatMap(([vault, items]) => all(items).map((slip) => ({ ...slip, vault })));
  }

  function rrf(items, query) {
    const terms = words(query);
    const signals = items.map((slip) => {
      const title = words(titleOf(slip) + ' ' + domainOf(slip) + ' ' + tagsOf(slip.tags).join(' '));
      const body = words(slip.text + ' ' + (slip.fix || '') + ' ' + (slip.rationale || ''));
      return { slip, title: terms.reduce((sum, term) => sum + Number(title.includes(term)), 0),
        body: terms.reduce((sum, term) => sum + Number(body.includes(term)), 0) };
    }).filter((hit) => !terms.length || hit.title || hit.body);
    const scores = new Map();
    for (const channel of ['title', 'body', 'usage']) {
      const score = (hit) => channel === 'usage' ? (hit.slip.hitCount || 0) + 3 * Number(hit.slip.pinned) : hit[channel];
      signals.filter((hit) => channel === 'usage' || score(hit) > 0)
        .sort((a, b) => score(b) - score(a) || keyOf(a.slip).localeCompare(keyOf(b.slip)))
        .forEach(({ slip }, index) => scores.set(slip, (scores.get(slip) || 0) + 1 / (60 + index + 1)));
    }
    return [...scores].sort((a, b) => b[1] - a[1]).map(([slip]) => slip);
  }

  async function staticPack(query, budget, domain, vault = 'engineering') {
    const sections = { preferences: [], gotchas: [], decisionsAndPatterns: [] };
    const profile = state.offTheRecord ? {} : state.profile || {};
    const sharedProfile = profile.agentPreviewJson || null;
    const profileText = sharedProfile ? profile.agentPreviewMarkdown || '## Shared profile\n' + JSON.stringify(sharedProfile) : '';
    const headings = { preferences: t('pack.legendPreferences'), gotchas: t('pack.legendGotchas'), decisionsAndPatterns: 'Decisions & patterns' };
    const vaultPolicy = all(state.vaults).find((item) => item.name === vault);
    const canRead = !state.offTheRecord && (!vaultPolicy || (vaultPolicy.mode !== 'write-only' && vaultPolicy.encryptionTier === 'open'));
    const options = canRead ? staticSlips().filter((slip) => (slip.state || 'active') === 'active' &&
      vaultOf(slip) === vault && (!domain || domainOf(slip) === domain)) : [];
    const line = (slip) => '- **' + titleOf(slip) + '** (' + keyOf(slip) + '): ' + (slip.text || '') +
      (slip.fix ? '\n  Fix: ' + slip.fix : '') + (slip.rationale ? '\n  Rationale: ' + slip.rationale : '');
    const assemble = (includeProfile) => ['# Context pack', includeProfile && profileText,
      ...Object.entries(sections).map(([key, list]) => list.length ? '## ' + headings[key] + '\n' + list.map(line).join('\n') : ''),
    ].filter(Boolean).join('\n\n');
    const includeProfile = tokenEstimate(assemble(true)) <= budget;
    const packedIds = [];
    for (const slip of rrf(options, query)) {
      const list = sections[sectionOf(slip)];
      list.push(slip);
      if (tokenEstimate(assemble(includeProfile)) > budget) list.pop();
      else packedIds.push(keyOf(slip));
    }
    const markdown = assemble(includeProfile);
    return { query, budgetTokens: budget, estimatedTokens: tokenEstimate(markdown), sha256: await digest(markdown),
      sections, sharedProfile: includeProfile ? sharedProfile : null, markdown, packedIds, vaultsQueried: canRead ? [vault] : [] };
  }

  function renderBudget() {
    $('pack-budget-value').value = fmt.format(Number($('pack-budget').value));
  }

  function sectionWeight(section) {
    if (section == null) return 0;
    if (typeof section === 'string') return tokenEstimate(section);
    if (Array.isArray(section)) return section.reduce((sum, item) => sum + sectionWeight(item), 0);
    return Number(section.estimatedTokens ?? section.tokens) || tokenEstimate(section.markdown ||
      [section.title, section.text, section.fix, section.rationale].filter(Boolean).join(' ') || JSON.stringify(section));
  }

  function renderPack() {
    const limit = Number(pack?.budgetTokens) || Number($('pack-budget').value);
    const used = Number(pack?.estimatedTokens) || 0;
    const markdown = pack?.markdown || '';
    const weights = packParts.map(([, , key]) => sectionWeight(key === 'sharedProfile' ? pack?.sharedProfile : pack?.sections?.[key]));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const segments = packParts.map(([, type], index) => [total ? weights[index] / total * used / limit : 0, type]);
    $('pack-result').replaceChildren(
      el('div', { className: 'pack-totals' }, [el('strong', { text: fmt.format(used) + ' / ' + fmt.format(limit) }), mono(t('pack.tokensUnit'))]),
      meter(segments, used + ' of ' + limit + ' tokens'),
      el('ul', { className: 'pack-key' }, packParts.map(([label, type]) => el('li', {}, [
        el('i', { className: 'swatch ' + type, 'aria-hidden': 'true' }), t(label),
      ]))),
      ...(markdown ? [preview(markdown, localText("Exact context-pack Markdown", "Bağlam paketinin Markdown içeriği")), action(t('pack.copyMarkdown'), () => copy(markdown), { icon: 'copy' })] : []),
    );
    updatePackedNodes();
    requestGraph();
  }

  function packedKeys() {
    const direct = all(pack?.packedIds);
    const items = Object.values(pack?.sections || {}).flatMap((section) => all(section));
    return new Set([...direct, ...items].map((item) => {
      if (item && typeof item === 'object') {
        const slip = item.slip || item;
        const id = slip.id ?? slip.slipId;
        return id == null ? null : slip.vault ? keyOf({ ...slip, id }) :
          all(pack?.vaultsQueried).length === 1 ? pack.vaultsQueried[0] + ':' + id : String(id);
      }
      const id = String(item);
      return !id.includes(':') && all(pack?.vaultsQueried).length === 1 ? pack.vaultsQueried[0] + ':' + id : id;
    }).filter(Boolean));
  }

  function toggleGraphSettings(open) {
    $('graph-settings').hidden = !open;
    $('graph-settings-toggle').setAttribute('aria-expanded', String(open));
    if (open) $('graph-settings').querySelector('select')?.focus();
  }

  function setGraphPref(key, value) {
    graphPrefs = { ...graphPrefs, [key]: value };
    rememberPrefs({ graphPrefs }, true);
    if (['nodeScale', 'repulsion', 'linkForce', 'haloScale'].includes(key)) {
      for (const n of graphNodes) n.r = radius(n);
      resolveNebulaOverlaps(28, Math.max(30, 26 * (graphPrefs.haloScale ?? 1)));
      heatGraph();
    }
    requestGraph();
  }

  function renderGraphSettings() {
    const slider = (key, label, min, max, step) => {
      const output = el('output', { text: graphPrefs[key], for: 'graph-' + key });
      const control = input(key, graphPrefs[key], { id: 'graph-' + key, type: 'range', min, max, step,
        oninput: event => {
          output.value = event.target.value;
          setGraphPref(key, event.target.valueAsNumber);
        } });
      return el('label', { className: 'field' }, [t(label), control, output]);
    };
    $('graph-settings').replaceChildren(el('h3', { id: 'graph-settings-title', text: t('graph.settingsTitle') }),
      field(t('graph.orbStyle'), select('orbStyle', [['glass', t('graph.orbLiquidGlass')], ['minimal', t('graph.orbMinimal')], ['rings', t('graph.orbRings')]],
        graphPrefs.orbStyle, { onchange: event => setGraphPref('orbStyle', event.target.value) })),
      slider('nodeScale', 'graph.nodeSize', .6, 1.8, .1),
      slider('repulsion', 'graph.repulsion', 40, 260, 5),
      slider('linkForce', 'graph.linkPull', .2, 2, .1),
      slider('labelDensity', 'graph.labelDensity', 0, 2, 1),
      slider('haloScale', 'graph.haloSize', .4, 2.2, .1),
      ...[['showHalos','graph.domainHalos'], ['showArrows','graph.edgeArrows']].map(([key,label]) =>
        check(key, t(label), graphPrefs[key], { change: event => setGraphPref(key, event.target.checked) })),
      el('div', { className: 'actions' }, [
        button(t('graph.relayout'), () => { layoutSeed += .8; rebuildGraph(); }),
        button(t('graph.resetDefaults'), () => {
          graphPrefs = { ...graphDefaults };
          rememberPrefs({ graphPrefs }, true);
          layoutSeed = 0;
          renderGraphSettings();
          rebuildGraph();
        }),
      ]));
  }

  function renderAtlas() {
    const { nodes, edges } = graphData();
    const domains = unique(all(nodes).map(domainOf)).sort();
    $('atlas-stats').replaceChildren(...[[all(nodes).length, t('atlas.statsSlips')], [all(edges).length, t('atlas.statsLinks')], [domains.length, t('atlas.statsDomains')]].map(([value, label]) =>
      el('div', {}, [el('dt', { text: label }), el('dd', { text: fmt.format(value) })])));
    const focusDomain = graphFilter.domain;
    const featured = unique([...domains.slice(0, 4), focusDomain]);
    $('graph-filters').replaceChildren(
      ...[['', t('atlas.allDomains')], ...featured.map((name) => [name, name])].map(([value, name]) => el('button', {
        type: 'button', className: 'chip', 'aria-pressed': String(focusDomain === value),
        onclick: (event) => {
          graphFilter.domain = value;
          updateGraphFilters();
          [...$('graph-filters').querySelectorAll('button')].find((item) => item.textContent === event.target.textContent)?.focus();
        },
      }, [name])),
      ...(domains.length > featured.length ? [select('graph-domain', [['', t('atlas.moreDomains')], ...domains.filter((name) => !featured.includes(name)).map((name) => [name, name])], '', {
        className: 'filter-select', 'aria-label': localText("More graph domains", "Diğer harita alanları"), onchange: (event) => {
          graphFilter.domain = event.target.value;
          updateGraphFilters();
        },
      })] : []),
      select('graph-kind', [['', t('atlas.allKinds')], ...kinds], graphFilter.kind, {
        className: 'filter-select', 'aria-label': localText("Graph kind", "Kayıt türü"), onchange: (event) => {
          graphFilter.kind = event.target.value;
          updateGraphFilters();
          $('graph-filters').querySelector('[name="graph-kind"]')?.focus();
        },
      }),
    );
    $('graph-note').textContent = [focusDomain, graphFilter.kind].filter(Boolean).join(' / ') || t('atlas.allDomains');
  }

  function updateGraphFilters() {
    renderAtlas();
    rebuildGraph();
  }

  function graphSlice() {
    const raw = graphData();
    const nodes = all(raw.nodes).filter((node) => (!graphFilter.domain || domainOf(node) === graphFilter.domain) &&
      (!graphFilter.kind || node.kind === graphFilter.kind));
    const byKey = new Map(nodes.map((node) => [keyOf(node), node]));
    const byId = new Map();
    for (const node of nodes) {
      const id = String(node.id);
      byId.set(id, byId.has(id) ? null : node);
    }
    const match = (id, vault) => vault ? byKey.get(vault + ':' + id) : byId.get(String(id));
    const edges = all(raw.edges).flatMap((edge) => {
      const from = match(edge.fromId, edge.fromVault || edge.vault);
      const to = match(edge.toId, edge.toVault || edge.vault);
      return from && to && from !== to ? [{ ...edge, fromKey: keyOf(from), toKey: keyOf(to) }] : [];
    });
    return { nodes, edges };
  }

  function canvasExport() {
    const { nodes, edges } = graphSlice();
    const groups = new Map();
    for (const node of nodes) {
      const domain = domainOf(node);
      if (!groups.has(domain)) groups.set(domain, []);
      groups.get(domain).push(node);
    }
    const output = { nodes: [], edges: [] };
    const ids = new Map();
    let y = 0;
    for (const [domain, domainNodes] of groups) {
      const index = output.nodes.length;
      const height = Math.ceil(domainNodes.length / 3) * 175 + 70;
      const color = String((index % 6) + 1);
      output.nodes.push({ id: 'group-' + index, type: 'group', x: 0, y, width: 1080, height, color, label: domain });
      domainNodes.forEach((node, column) => {
        const id = 'slip-' + keyOf(node);
        ids.set(keyOf(node), id);
        output.nodes.push({ id, type: 'text', x: 26 + (column % 3) * 344, y: y + 38 + Math.floor(column / 3) * 175,
          width: 320, height: 146, color, text: '### ' + titleOf(node) + '\n' + keyOf(node) + ' / rev ' + revOf(node) +
            '\n\n' + (node.text || state.detailsByKey?.[keyOf(node)]?.slip?.text || '') });
      });
      y += height + 30;
    }
    output.edges = edges.map((edge, index) => ({ id: 'edge-' + index, fromNode: ids.get(edge.fromKey), toNode: ids.get(edge.toKey),
      toEnd: 'arrow', label: edge.label || edge.edgeKind, color: edge.edgeKind === 'contradicts' ? '2' : edge.edgeKind === 'supersedes' ? '1' : '4' }));
    download('slipdex-lineage.canvas', JSON.stringify(output, null, 2), 'application/json');
  }

  class SecondOrderDynamics {
    constructor(value) {
      this.value = this.target = value;
      this.velocity = 0;
    }

    step(delta) {
      if (motionReduced()) return this.snap(this.target);
      const frequency = 28;
      const displacement = this.value - this.target;
      const change = this.velocity + frequency * displacement;
      const decay = Math.exp(-frequency * delta);
      this.value = this.target + (displacement + change * delta) * decay;
      this.velocity = (this.velocity - frequency * change * delta) * decay;
      if (Math.abs(this.target - this.value) < 0.0008) this.snap(this.target);
      return this.value;
    }

    snap(value) {
      this.value = this.target = value;
      this.velocity = 0;
      return value;
    }
  }

  const canvas = $('lineage');
  const ctx = canvas.getContext('2d');
  const view = { width: 0, height: 0, dpr: 1 };
  const zoom = new SecondOrderDynamics(1);
  const pan = { x: 0, y: 0 };
  const panX = new SecondOrderDynamics(0);
  const panY = new SecondOrderDynamics(0);
  const camera = { scale: 1, x: 0, y: 0 };
  let zoomAnchor = null;
  let graphColors = null;
  let graphNodes = [];
  let graphLinks = [];
  let graphGroups = [];
  let spotlight = new Set();
  let matches = new Set();
  let graphQuery = '';
  let cooling = 0;
  let animatingLight = false;
  let layoutSeed = 0;
  let packedNodes = new Set();
  let mini = null;
  let hover = null;
  let hoverGroup = null;
  let graphSelection = null;
  let dragging = null;
  let graphFrame = 0;
  let lastFrame = 0;
  let simulating = false;

  function radius(node) {
    const weight = Math.sqrt(node.neighbors.size) * 1.15 + (node.slip.pinned ? 1.1 : 0) + (node.verified ? 0.9 : 0);
    return Math.min(11.5, 4.8 + weight) * graphPrefs.nodeScale;
  }

  function heatGraph() {
    cooling = 1;
    simulating = graphNodes.length > 0;
    requestGraph();
  }

  function focusGraph() {
    const current = hover || graphSelection;
    spotlight = new Set();
    if (current) {
      spotlight.add(current);
      for (const first of current.neighbors) {
        spotlight.add(first);
        for (const second of first.neighbors) spotlight.add(second);
      }
    }
    matches = new Set(graphQuery ? graphNodes.filter(node => node.search.includes(graphQuery)) : []);
    animatingLight = true;
    requestGraph();
  }

  function resizeGraph() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const width = rect.width;
    const height = rect.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (width === view.width && height === view.height && dpr === view.dpr) return;
    Object.assign(view, { width, height, dpr });
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    rebuildGraph();
  }

  function computeGroupHalos() {
    const hScale = graphPrefs.haloScale ?? 1;
    for (const g of graphGroups) {
      const items = g.nodes;
      if (!items || !items.length) { g.halo = null; continue; }
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of items) {
        const extent = n.r + (n.verified ? 4.5 : 0);
        if (n.x - extent < minX) minX = n.x - extent;
        if (n.x + extent > maxX) maxX = n.x + extent;
        if (n.y - extent < minY) minY = n.y - extent;
        if (n.y + extent > maxY) maxY = n.y + extent;
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      let maxDist = 0;
      for (const n of items) {
        const edgeDist = Math.hypot(n.x - cx, n.y - cy) + n.r + (n.verified ? 4.5 : 0);
        if (edgeDist > maxDist) maxDist = edgeDist;
      }
      const innerR = Math.max(18 * hScale, maxDist + 10 * hScale);
      const outerR = innerR + 22 * hScale;
      g.halo = { cx, cy, innerR, outerR };
    }
  }

  function resolveNebulaOverlaps(maxPasses = 16, minGap = 30) {
    const pinnedGroup = dragging?.group || dragging?.node?.group || null;
    let maxMoved = 0;
    for (let pass = 0; pass < maxPasses; pass++) {
      computeGroupHalos();
      let movedThisPass = 0;
      for (let i = 0; i < graphGroups.length; i++) {
        const a = graphGroups[i];
        if (!a.halo) continue;
        for (let j = i + 1; j < graphGroups.length; j++) {
          const b = graphGroups[j];
          if (!b.halo) continue;
          const dx = b.halo.cx - a.halo.cx || 0.01;
          const dy = b.halo.cy - a.halo.cy || 0.01;
          const d = Math.hypot(dx, dy) || 0.01;
          const minDist = a.halo.innerR + b.halo.innerR + minGap;
          if (d >= minDist) continue;
          const overlap = minDist - d + 0.5;
          const nx = dx / d;
          const ny = dy / d;
          const aShare = pinnedGroup === a ? 0 : (pinnedGroup === b ? 1 : 0.5);
          const bShare = 1 - aShare;
          if (aShare > 0) {
            const sx = -nx * overlap * aShare;
            const sy = -ny * overlap * aShare;
            a.x += sx;
            a.y += sy;
            for (const n of a.nodes) { n.x += sx; n.y += sy; }
            movedThisPass = Math.max(movedThisPass, Math.hypot(sx, sy));
          }
          if (bShare > 0) {
            const sx = nx * overlap * bShare;
            const sy = ny * overlap * bShare;
            b.x += sx;
            b.y += sy;
            for (const n of b.nodes) { n.x += sx; n.y += sy; }
            movedThisPass = Math.max(movedThisPass, Math.hypot(sx, sy));
          }
        }
      }
      maxMoved = Math.max(maxMoved, movedThisPass);
      if (movedThisPass < 0.25) break;
    }
    computeGroupHalos();
    return maxMoved;
  }

  function graphWorldBounds() {
    if (!graphNodes.length) return { minX: 0, maxX: view.width || 1, minY: 0, maxY: view.height || 1 };
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const g of graphGroups) {
      if (!g.halo) continue;
      const pad = graphPrefs.showHalos ? g.halo.outerR : g.halo.innerR;
      minX = Math.min(minX, g.halo.cx - pad);
      maxX = Math.max(maxX, g.halo.cx + pad);
      minY = Math.min(minY, g.halo.cy - pad - 18);
      maxY = Math.max(maxY, g.halo.cy + pad);
    }
    for (const n of graphNodes) {
      minX = Math.min(minX, n.x - n.r - 12);
      maxX = Math.max(maxX, n.x + n.r + 12);
      minY = Math.min(minY, n.y - n.r - 16);
      maxY = Math.max(maxY, n.y + n.r + 12);
    }
    if (!Number.isFinite(minX)) return { minX: 0, maxX: view.width || 1, minY: 0, maxY: view.height || 1 };
    return { minX, maxX, minY, maxY };
  }

  function rebuildGraph() {
    if (!view.width) return;
    const { nodes, edges } = graphSlice();
    const domains = new Map();
    for (const slip of nodes) {
      const domain = domainOf(slip);
      if (!domains.has(domain)) domains.set(domain, []);
      domains.get(domain).push(slip);
    }
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const entries = [...domains].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const centerX = view.width * 0.5;
    const centerY = view.height * 0.5;
    const hScale = graphPrefs.haloScale ?? 1;
    const baseSpread = Math.max(Math.min(view.width, view.height) * 0.34, Math.sqrt(entries.length) * 66);
    graphGroups = entries.map(([domain, members], index) => {
      const angle = index * goldenAngle + 0.32 + layoutSeed;
      const estR = Math.max(24 * hScale, Math.sqrt(members.length) * 20 + 18 * hScale);
      const distance = index === 0 ? 0 : (0.45 + 0.65 * Math.sqrt(index / Math.max(1, entries.length - 1))) * baseSpread;
      const x = centerX + Math.cos(angle) * distance * 1.15;
      const y = centerY + Math.sin(angle) * distance * 0.88;
      return { domain, members, index, x, y, estR, nodes: [], halo: null };
    });
    // Pre-relax domain centers so multi-domain graphs begin with zero nebula overlap
    for (let iter = 0; iter < 36; iter++) {
      let moved = false;
      for (let i = 0; i < graphGroups.length; i++) {
        const a = graphGroups[i];
        for (let j = i + 1; j < graphGroups.length; j++) {
          const b = graphGroups[j];
          const dx = b.x - a.x || 0.01;
          const dy = b.y - a.y || 0.01;
          const d = Math.hypot(dx, dy);
          const minDist = a.estR + b.estR + 34;
          if (d < minDist) {
            const push = (minDist - d) * 0.52;
            const nx = dx / d;
            const ny = dy / d;
            a.x -= nx * push;
            a.y -= ny * push;
            b.x += nx * push;
            b.y += ny * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    graphNodes = graphGroups.flatMap(group => group.members.slice().sort((a, b) => keyOf(a).localeCompare(keyOf(b))).map((slip, i) => {
      const key = keyOf(slip);
      const angle = goldenAngle * i + group.index + layoutSeed;
      const distance = Math.sqrt(i + 0.45) * 18;
      const node = { key, slip, group, x: group.x + Math.cos(angle) * distance, y: group.y + Math.sin(angle) * distance,
        vx: 0, vy: 0, neighbors: new Set(), light: 1, fixed: false,
        verified: flag(slip, 'humanVerified', 'human_verified') || flag(slip, 'legacyLocked', 'legacy_locked'),
        search: fold([titleOf(slip), slip.text, group.domain, slip.kind, ...tagsOf(slip.tags), key].join(' ')) };
      group.nodes.push(node);
      return node;
    }));
    const byKey = new Map(graphNodes.map(node => [node.key, node]));
    graphLinks = edges.map(edge => {
      const from = byKey.get(edge.fromKey);
      const to = byKey.get(edge.toKey);
      from.neighbors.add(to);
      to.neighbors.add(from);
      return { edge, from, to, light: 0 };
    });
    for (const node of graphNodes) node.r = radius(node);
    hover = null;
    hoverGroup = null;
    dragging = null;
    graphSelection = byKey.get(graphSelection?.key) || null;
    updatePackedNodes();
    computeGroupHalos();
    // Run settle ticks + hard nebula packing so initial frame opens with zero overlapping nebulas
    cooling = 1;
    for (let step = 0; step < 48; step++) integrateGraph(1 / 60);
    resolveNebulaOverlaps(60, Math.max(32, 28 * hScale));
    fitGraph(true);
    renderReadout();
    heatGraph();
  }

  function updatePackedNodes() {
    const keys = packedKeys();
    const counts = new Map();
    for (const { slip } of graphNodes) counts.set(slip.id, (counts.get(slip.id) || 0) + 1);
    packedNodes = new Set(graphNodes.filter(n => keys.has(n.key) || (counts.get(n.slip.id) === 1 && keys.has(String(n.slip.id)))));
  }

  function integrateGraph(dt) {
    const grid = new Map();
    const cell = Math.max(64, Math.sqrt(graphPrefs.repulsion) * 6);
    for (const n of graphNodes) {
      n.vx += (n.group.x - n.x) * 0.048;
      n.vy += (n.group.y - n.y) * 0.048;
      const gx = Math.floor(n.x / cell);
      const gy = Math.floor(n.y / cell);
      for (let x = gx - 1; x <= gx + 1; x++) {
        for (let y = gy - 1; y <= gy + 1; y++) {
          const bucket = grid.get(x + ':' + y);
          if (!bucket) continue;
          for (const other of bucket) {
            if (n.group !== other.group) continue;
            const dx = n.x - other.x || 0.01;
            const dy = n.y - other.y || 0.01;
            const d = Math.max(1, Math.hypot(dx, dy));
            if (d >= cell) continue;
            const overlap = Math.max(0, n.r + other.r + 13 - d);
            const push = (graphPrefs.repulsion * 7.2 / (d*d + 20) * (1 - d/cell) + overlap * 0.24) / d;
            n.vx += dx * push;
            n.vy += dy * push;
            other.vx -= dx * push;
            other.vy -= dy * push;
          }
        }
      }
      const key = gx + ':' + gy;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(n);
    }
    for (const { from, to } of graphLinks) {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const sameGroup = from.group === to.group;
      const rest = sameGroup ? 42 : 160;
      const strength = sameGroup ? 0.014 : 0.0005;
      const pull = (d - rest) * graphPrefs.linkForce * strength / (d * Math.sqrt(Math.max(from.neighbors.size, to.neighbors.size)));
      from.vx += dx * pull;
      from.vy += dy * pull;
      to.vx -= dx * pull;
      to.vy -= dy * pull;
    }
    let energy = 0;
    for (const n of graphNodes) {
      if (n.fixed) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.74 * cooling;
      n.vy *= 0.74 * cooling;
      energy = Math.max(energy, n.vx * n.vx + n.vy * n.vy);
      n.x += n.vx;
      n.y += n.vy;
    }
    // Hard-constraint multi-pass nebula solver: guarantees 0 overlapping nebula rings
    const sepGap = Math.max(30, 26 * (graphPrefs.haloScale ?? 1));
    const sepMoved = resolveNebulaOverlaps(14, sepGap);
    energy = Math.max(energy, sepMoved * sepMoved);
    cooling *= Math.exp(-3.1 * dt);
    simulating = !motionReduced() && energy >= 0.04;
  }

  function requestGraph() {
    if (!ctx || active !== 'constellation' || document.hidden || graphFrame) return;
    graphFrame = requestAnimationFrame(drawGraph);
  }

  function colorSet() {
    const computed = getComputedStyle(document.documentElement);
    return Object.fromEntries(['ink', 'secondary', 'muted', 'green', 'gold', 'accent', 'blue', 'violet', 'teal', 'rose', 'specular', 'line', 'paper', 'rail'].map((key) =>
      [key, computed.getPropertyValue('--' + key).trim()]));
  }

  function ellipse(x, y, rx, ry, fill, stroke, alpha = 1, width = 1) {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function clipLabel(value, maxChars) {
    const str = String(value ?? '').trim();
    return str.length <= maxChars ? str : str.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '\u2026';
  }

  function drawEdge(link, focused) {
    const { edge, from, to } = link;
    const kind = edge.edgeKind;
    const intra = from.group === to.group;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    const bend = clamp(dist * (kind === 'contradicts' ? 0.34 : (intra ? 0.20 : 0.14)), 10, 46);
    const offsetX = -dy / dist * bend;
    const offsetY = dx / dist * bend;
    const ax = from.x + dx * 0.28 + offsetX;
    const ay = from.y + dy * 0.28 + offsetY;
    const bx = to.x - dx * 0.27 + offsetX;
    const by = to.y - dy * 0.27 + offsetY;
    const angle = Math.atan2(to.y - by, to.x - bx);
    const endX = to.x - Math.cos(angle) * (to.r + 3);
    const endY = to.y - Math.sin(angle) * (to.r + 3);

    const spotlight = link.light > 0.5;
    const color = kind === 'contradicts'
      ? graphColors.gold
      : kind === 'supersedes'
        ? graphColors.accent
        : kind === 'blocks' && spotlight
          ? graphColors.violet
          : spotlight
            ? graphColors.blue
            : graphColors.muted;
    const rest = document.documentElement.dataset.theme === 'dark' ? 0.17 : 0.15;
    const alpha = link.light * 0.88 + (1 - link.light) * rest * (focused ? 0.18 : 1);
    const lineWidth = 0.78 + link.light * 0.82;
    const arrowSize = 4.6;

    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(kind === 'contradicts' ? [4, 3] : []);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.bezierCurveTo(ax, ay, bx, by, endX, endY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    if (!graphPrefs.showArrows || !spotlight) { ctx.globalAlpha = 1; return; }
    ctx.moveTo(endX, endY);
    ctx.lineTo(endX - arrowSize * Math.cos(angle - 0.49), endY - arrowSize * Math.sin(angle - 0.49));
    ctx.lineTo(endX - arrowSize * Math.cos(angle + 0.49), endY - arrowSize * Math.sin(angle + 0.49));
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function groupColor(index) {
    return graphColors[['accent', 'green', 'blue', 'gold', 'violet', 'teal', 'rose'][index % 7]];
  }

  function drawGraph(time) {
    graphFrame = 0;
    if (document.hidden || !view.width || active !== 'constellation') {
      lastFrame = 0;
      return;
    }
    const dt = lastFrame ? clamp((time - lastFrame) / 1000, 0.001, 0.045) : 1 / 60;
    lastFrame = time;
    const scale = zoom.step(dt);
    if (zoomAnchor) {
      pan.x = zoomAnchor.x - zoomAnchor.worldX * scale - view.width * (1 - scale) / 2;
      pan.y = zoomAnchor.y - zoomAnchor.worldY * scale - view.height * (1 - scale) / 2;
      if (zoom.value === zoom.target) zoomAnchor = null;
    }
    if (zoomAnchor || zoom.value !== zoom.target) {
      panX.snap(pan.x);
      panY.snap(pan.y);
    }
    panX.target = pan.x;
    panY.target = pan.y;
    camera.scale = scale;
    camera.x = panX.step(dt) + view.width * (1 - scale) / 2;
    camera.y = panY.step(dt) + view.height * (1 - scale) / 2;
    if (simulating) integrateGraph(dt);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    graphColors ||= colorSet();
    animatingLight = false;
    if (!graphNodes.length) {
      ctx.fillStyle = graphColors.secondary;
      ctx.font = '500 14px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(mode === 'opening' ? localText("Opening lineage map", "Harita açılıyor") : localText("No slips in this view", "Bu görünümde kayıt yok"), view.width / 2, view.height / 2);
      ctx.textAlign = 'left';
    } else {
      drawMapContents();
      drawMinimap();
    }
    $('zoom-level').textContent = Math.round(scale * 100) + '%';
    if (simulating || animatingLight || zoom.value !== zoom.target || panX.value !== panX.target || panY.value !== panY.target) requestGraph();
    else lastFrame = 0;
  }

  function drawMapContents() {
    const current = hover || graphSelection;
    const focused = Boolean(current || graphQuery);
    const visible = n => spotlight.has(n) || matches.has(n);
    const ease = (value, target) => {
      if (motionReduced() || Math.abs(target - value) < 0.015) return target;
      animatingLight = true;
      return value + (target - value) * 0.32;
    };
    ctx.save();
    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.scale, camera.scale);
    const isDark = document.documentElement.dataset.theme === 'dark';
    computeGroupHalos();
    for (const g of graphGroups) {
      if (!g.halo || !graphPrefs.showHalos) continue;
      const { cx, cy, innerR, outerR } = g.halo;
      const color = groupColor(g.index);
      const activeNebula = dragging?.group === g || (!hover && hoverGroup === g);
      const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, outerR);
      halo.addColorStop(0, color);
      halo.addColorStop(clamp(innerR / outerR, 0.28, 0.84), color);
      halo.addColorStop(1, 'transparent');
      const mist = isDark
        ? (activeNebula ? 0.16 : focused ? 0.042 : 0.105)
        : (activeNebula ? 0.11 : focused ? 0.028 : 0.068);
      ellipse(cx, cy, outerR, outerR, halo, null, mist);
      const rimAlpha = isDark
        ? (activeNebula ? 0.36 : focused ? 0.055 : 0.15)
        : (activeNebula ? 0.28 : focused ? 0.045 : 0.12);
      ellipse(cx, cy, innerR, innerR, null, color, rimAlpha, activeNebula ? 1.15 : 0.75);
    }
    for (const link of graphLinks) {
      link.light = ease(link.light, focused && ((spotlight.has(link.from) && spotlight.has(link.to)) || matches.has(link.from) || matches.has(link.to)) ? 1 : 0);
      drawEdge(link, focused);
    }
    const labels = [];
    const domainLabels = new Map();
    for (const n of graphNodes) {
      const { x, y, r } = n;
      n.light = ease(n.light, !focused || visible(n) ? 1 : 0.18);
      const a = n.light;
      const color = groupColor(n.group.index);
      const bright = n === current || matches.has(n) || packedNodes.has(n);
      if (bright) {
        const bloom = ctx.createRadialGradient(x, y, r * 0.4, x, y, r * 2.5);
        bloom.addColorStop(0, color);
        bloom.addColorStop(1, 'transparent');
        ellipse(x, y, r * 2.5, r * 2.5, bloom, null, a * (isDark ? 0.36 : 0.22));
      }
      if (n.verified || bright) {
        ctx.save();
        ctx.globalAlpha = a * (bright ? 0.72 : 0.48);
        ctx.strokeStyle = bright ? color : graphColors.green;
        ctx.lineWidth = bright ? 1.15 : 0.9;
        if (n.verified && !bright) ctx.setLineDash([2.5, 2.5]);
        ctx.beginPath();
        ctx.arc(x, y, r + 3.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (graphPrefs.orbStyle === 'glass') {
        ellipse(x, y, r, r, graphColors.paper, null, a * (isDark ? 0.42 : 0.74));
        const lens = ctx.createRadialGradient(x, y, r * 0.12, x, y, r);
        lens.addColorStop(0, 'transparent');
        lens.addColorStop(0.68, color);
        lens.addColorStop(1, color);
        ellipse(x, y, r, r, lens, null, a * (isDark ? 0.34 : 0.22));
        ellipse(x, y, r, r, null, color, a * (isDark ? 0.84 : 0.7), 1.1);
        ctx.strokeStyle = graphColors.specular;
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = a * (isDark ? 0.4 : 0.7);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.5, r - 1), Math.PI * 1.16, Math.PI * 1.84);
        ctx.stroke();
        ctx.globalAlpha = 1;
        const coreR = clamp(r * 0.34, 2, 3.6);
        ellipse(x, y, coreR, coreR, color, null, a * 0.96);
      } else if (graphPrefs.orbStyle === 'rings') {
        ellipse(x, y, r, r, graphColors.paper, color, a * 0.9, 1.25);
        ellipse(x, y, r * 0.62, r * 0.62, null, color, a * 0.45, 0.75);
        ellipse(x, y, Math.max(1.8, r * 0.26), Math.max(1.8, r * 0.26), color, null, a * 0.95);
      } else {
        ellipse(x, y, r * 0.76, r * 0.76, color, graphColors.paper, a * 0.96, 1.1);
      }
      if (!focused && graphPrefs.labelDensity > 0) {
        const leader = domainLabels.get(n.group);
        if (!leader || n.y < leader.y) domainLabels.set(n.group, n);
      }
      if (n === current || matches.has(n) || (!focused && (graphPrefs.labelDensity === 2 ||
          (graphPrefs.labelDensity === 1 && (camera.scale > 1.45 || (n.neighbors.size >= 7 && n.slip.pinned)))))) labels.push(n);
    }
    const occupied = [];
    const toolsLeft = (view.width - 52 - camera.x) / camera.scale;
    const toolsBottom = (175 - camera.y) / camera.scale;
    const behindTools = (x, y, width) => x + width > toolsLeft && y < toolsBottom;
    ctx.font = '600 ' + (10/camera.scale) + 'px ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    for (const [group, top] of domainLabels) {
      const label = group.domain;
      const w = ctx.measureText(label).width;
      const anchorX = group.halo && graphPrefs.showHalos ? group.halo.cx : top.x;
      const anchorY = group.halo && graphPrefs.showHalos
        ? Math.min(top.y - top.r - 11 / camera.scale, group.halo.cy - group.halo.innerR - 7 / camera.scale)
        : top.y - top.r - 12 / camera.scale;
      const x = anchorX - w / 2;
      const y = anchorY;
      if (behindTools(x,y,w) || occupied.some(box => Math.abs(box.y-y)<15/camera.scale && x < box.x+box.w+4 && x+w+4 > box.x)) continue;
      occupied.push({ x, y, w });
      ctx.fillStyle = groupColor(group.index);
      ctx.fillText(label,x,y);
    }
    ctx.font = '500 ' + (11/camera.scale) + 'px system-ui';
    ctx.textBaseline = 'middle';
    for (const n of labels.sort((a,b) => Number(b === current)-Number(a === current) || b.neighbors.size-a.neighbors.size)) {
      const label = clipLabel(titleOf(n.slip), n === current ? 44 : 24);
      const w = ctx.measureText(label).width;
      const x = clamp(n.x+n.r+5, (4-camera.x)/camera.scale, (view.width-camera.x-4)/camera.scale-w);
      const y = n.y;
      if (behindTools(x,y,w) || occupied.some(box => Math.abs(box.y-y)<16/camera.scale && x < box.x+box.w+3 && x+w+3 > box.x)) continue;
      occupied.push({x,y,w});
      ctx.lineWidth = 3/camera.scale;
      ctx.strokeStyle = graphColors.paper;
      ctx.strokeText(label,x,y);
      ctx.fillStyle = graphColors.ink;
      ctx.fillText(label,x,y);
    }
    ctx.restore();
  }

  function drawMinimap() {
    if (view.width < 500) {
      mini = null;
      return;
    }
    const width = Math.min(116, view.width * 0.28);
    const height = width * 0.62;
    const x = view.width - width - 12;
    const y = view.height - height - 12;
    const bounds = graphWorldBounds();
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const fit = Math.min((width - 12) / bw, (height - 11) / bh);
    const ox = x + (width - bw * fit) / 2 - bounds.minX * fit;
    const oy = y + (height - bh * fit) / 2 - bounds.minY * fit;
    mini = { x, y, width, height, fit, ox, oy };
    ctx.fillStyle = graphColors.paper;
    ctx.strokeStyle = graphColors.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 4);
    ctx.fill();
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 2, y + 2, width - 4, height - 4);
    ctx.clip();
    for (const node of graphNodes) {
      ellipse(ox + node.x * fit, oy + node.y * fit, 1.35, 1.35, groupColor(node.group.index), null, 0.75);
    }
    ctx.strokeStyle = graphColors.accent;
    ctx.strokeRect(ox - camera.x / camera.scale * fit, oy - camera.y / camera.scale * fit, view.width * fit / camera.scale, view.height * fit / camera.scale);
    ctx.restore();
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function world(point) {
    return { x: (point.x - camera.x) / camera.scale, y: (point.y - camera.y) / camera.scale };
  }

  function nodeAt(p) {
    const position = world(p);
    return graphNodes.findLast((node) => Math.hypot(node.x - position.x, node.y - position.y) <= node.r + Math.max(3, 9 / camera.scale)) || null;
  }

  function groupAt(p) {
    if (!graphPrefs.showHalos) return null;
    const position = world(p);
    let best = null;
    for (const g of graphGroups) {
      if (!g.halo) continue;
      const dist = Math.hypot(position.x - g.halo.cx, position.y - g.halo.cy);
      if (dist <= g.halo.innerR + 6 && (!best || g.halo.innerR < best.halo.innerR)) best = g;
    }
    return best;
  }

  function renderReadout() {
    const node = hover || graphSelection;
    focusGraph();
    const display = $('graph-readout');
    display.hidden = !node;
    if (!node) {
      display.replaceChildren();
      return;
    }
    const slip = node.slip;
    display.replaceChildren(
      mono(vaultOf(slip) + ' #' + slip.id + ' / rev ' + revOf(slip)),
      el('strong', { text: titleOf(slip) }), mono(slip.kind + ' / ' + domainOf(slip)),
      ...(graphSelection === node ? [action(t('graph.openSlip'), () => showSlip(slip))] : []),
    );
  }

  function zoomAt(factor, at = { x: view.width / 2, y: view.height / 2 }) {
    const start = world(at);
    zoomAnchor = { ...at, worldX: start.x, worldY: start.y };
    zoom.target = clamp(zoom.target * factor, 0.28, 4.5);
    requestGraph();
  }

  function fitGraph(instant = false) {
    computeGroupHalos();
    const bounds = graphWorldBounds();
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const availW = Math.max(120, view.width - 72);
    const availH = Math.max(120, view.height - 40);
    const targetScale = clamp(Math.min(availW / bw, availH / bh), 0.3, 1.08);
    const midX = (bounds.minX + bounds.maxX) * 0.5;
    const midY = (bounds.minY + bounds.maxY) * 0.5;
    const targetPanX = (view.width * 0.5 - midX) * targetScale;
    const targetPanY = (view.height * 0.5 - midY) * targetScale;
    pan.x = targetPanX;
    pan.y = targetPanY;
    zoomAnchor = null;
    if (instant) {
      zoom.snap(targetScale);
      panX.snap(targetPanX);
      panY.snap(targetPanY);
    } else {
      zoom.target = targetScale;
    }
    requestGraph();
  }

  function bindGraph() {
    if (!ctx) return;
    new ResizeObserver(resizeGraph).observe(canvas);
    document.addEventListener('visibilitychange', requestGraph);
    document.fonts?.ready.then(requestGraph);
    $('zoom-in').addEventListener('click', () => zoomAt(1.25));
    $('zoom-out').addEventListener('click', () => zoomAt(0.8));
    $('zoom-reset').addEventListener('click', () => fitGraph(false));
    canvas.addEventListener('wheel', (event) => {
      const intentionalZoom = event.ctrlKey || event.metaKey || document.activeElement === canvas || zoom.value !== 1 || hover !== null;
      if (!intentionalZoom && window.innerWidth <= 899) return;
      event.preventDefault();
      zoomAt(Math.exp(clamp(-event.deltaY * 0.0019, -0.35, 0.35)), point(event));
    }, { passive: false });
    canvas.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      const p = point(event);
      if (mini && p.x >= mini.x && p.x < mini.x + mini.width && p.y >= mini.y && p.y < mini.y + mini.height) {
        if (zoom.value < 1.12) zoom.snap(1.6);
        zoomAnchor = null;
        pan.x = (view.width / 2 - (p.x - mini.ox) / mini.fit) * zoom.value;
        pan.y = (view.height / 2 - (p.y - mini.oy) / mini.fit) * zoom.value;
        requestGraph();
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      const hitNode = nodeAt(p);
      const hitGroup = hitNode ? null : groupAt(p);
      dragging = {
        id: event.pointerId,
        p,
        node: hitNode,
        group: hitGroup,
        startWorld: world(p),
        gx: hitGroup ? hitGroup.x : 0,
        gy: hitGroup ? hitGroup.y : 0,
        groupNodes: hitGroup ? hitGroup.nodes.map((n) => ({ node: n, x: n.x, y: n.y })) : null,
        x: pan.x,
        y: pan.y,
        moved: false,
      };
      zoomAnchor = null;
      zoom.snap(zoom.value);
      canvas.dataset.dragging = 'true';
    });
    canvas.addEventListener('pointermove', (event) => {
      const p = point(event);
      if (dragging?.id === event.pointerId) {
        const dx = p.x - dragging.p.x;
        const dy = p.y - dragging.p.y;
        if (!dragging.moved && Math.hypot(dx, dy) < 4) return;
        dragging.moved = true;
        if (dragging.node) {
          const position = world(p);
          Object.assign(dragging.node, position, { fixed: true });
          resolveNebulaOverlaps(10, Math.max(30, 26 * (graphPrefs.haloScale ?? 1)));
          heatGraph();
        } else if (dragging.group) {
          const curWorld = world(p);
          const wdx = curWorld.x - dragging.startWorld.x;
          const wdy = curWorld.y - dragging.startWorld.y;
          dragging.group.x = dragging.gx + wdx;
          dragging.group.y = dragging.gy + wdy;
          for (const item of dragging.groupNodes) {
            item.node.x = item.x + wdx;
            item.node.y = item.y + wdy;
            item.node.fixed = true;
          }
          resolveNebulaOverlaps(12, Math.max(30, 26 * (graphPrefs.haloScale ?? 1)));
          heatGraph();
        } else {
          pan.x = dragging.x + dx;
          pan.y = dragging.y + dy;
        }
        requestGraph();
        return;
      }
      const next = nodeAt(p);
      const nextGroup = next ? null : groupAt(p);
      if (next === hover && nextGroup === hoverGroup) return;
      hover = next;
      hoverGroup = nextGroup;
      canvas.dataset.hover = String(Boolean(hover));
      renderReadout();
      requestGraph();
    });
    const endPan = (event) => {
      if (dragging?.id !== event.pointerId) return;
      if (!dragging.moved && event.type === 'pointerup') graphSelection = dragging.node;
      if (dragging.node && dragging.moved) { dragging.node.fixed = false; heatGraph(); }
      if (dragging.group && dragging.moved) {
        for (const item of dragging.groupNodes) item.node.fixed = false;
        heatGraph();
      }
      dragging = null;
      delete canvas.dataset.dragging;
      renderReadout();
      requestGraph();
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, endPan);
    canvas.addEventListener('pointerleave', () => {
      hover = null;
      hoverGroup = null;
      delete canvas.dataset.hover;
      renderReadout();
      requestGraph();
    });
    canvas.addEventListener('keydown', (event) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && graphNodes.length) {
        const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1;
        const current = graphNodes.indexOf(graphSelection);
        graphSelection = graphNodes[(current < 0 ? 0 : current + direction + graphNodes.length) % graphNodes.length];
        hover = null;
        renderReadout();
        requestGraph();
      } else if (event.key === 'Enter' && graphSelection) {
        showSlip(graphSelection.slip).catch((error) => notify(error.message));
      } else if (event.key === '+' || event.key === '=') zoomAt(1.25);
      else if (event.key === '-') zoomAt(0.8);
      else if (event.key === '0') fitGraph();
      else return;
      event.preventDefault();
    });
  }


  function normalizeGraph(graph) {
    const raw = graph || emptyGraph();
    const nodes = all(raw.nodes).map((node) => ({
      ...node, id: node.slipId ?? (typeof node.id === 'string' && node.id.startsWith(vaultOf(node) + ':') ?
        node.id.slice(vaultOf(node).length + 1) : node.id),
    }));
    const splitKey = (key) => {
      const i = String(key || '').lastIndexOf(':');
      return i < 0 ? [undefined, key] : [key.slice(0, i), key.slice(i + 1)];
    };
    const edges = all(raw.edges).map((edge) => {
      const [fromVault, from] = splitKey(edge.source);
      const [toVault, to] = splitKey(edge.target);
      return { ...edge, fromVault: fromVault || edge.fromVault, toVault: toVault || edge.toVault, fromId: edge.fromId ?? from, toId: edge.toId ?? to,
        edgeId: edge.edgeId ?? edge.id, edgeKind: edge.edgeKind ?? edge.kind };
    });
    return { ...raw, nodes, edges };
  }

  function listStaticSlips() {
    const { vault, state: status, kind, domain, tag, q } = slipFilters;
    const policy = all(state.vaults).find((item) => item.name === vault);
    if (policy?.locked || policy?.mode === 'write-only') return [];
    const matched = staticSlips().filter((slip) => vaultOf(slip) === vault && (slip.state || 'active') === status &&
      (!kind || slip.kind === kind) && (!domain || domainOf(slip) === domain) && (!tag || tagsOf(slip.tags).some((item) => fold(item) === fold(tag))));
    return q ? rrf(matched, q) : matched.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.id - b.id);
  }

  async function loadIndex(append = false) {
    const version = ++slipQueryVersion;
    if (mode === 'static') {
      slipItems = listStaticSlips();
      slipCursor = null;
    } else if (mode === 'live') {
      const response = await api('/slips' + qs({ ...slipFilters, cursor: append ? slipCursor : undefined }));
      if (version !== slipQueryVersion) return;
      const items = all(response.items).map((item) => item.slip ? { ...item.slip, vault: item.slip.vault || item.vault } : item)
        .filter((item) => !item.state || item.state === slipFilters.state);
      slipItems = append ? [...slipItems, ...items] : items;
      slipCursor = response.nextCursor;
    } else {
      slipItems = [];
    }
    if (active === 'slips') updateIndexList();
  }

  function changeSlipFilter(name, value, debounce = false) {
    slipFilters[name] = value;
    if (name === 'vault' || name === 'state') slipTagList = null;
    ++slipQueryVersion;
    clearTimeout(slipSearchTimer);
    const run = () => loadIndex().catch((error) => notify(error.message));
    if (mode === 'live' && debounce) slipSearchTimer = setTimeout(run, 170);
    else run();
  }

  function proposalSlip(proposal) {
    return { vault: vaultOf(proposal), id: proposal.memoryId ?? proposal.slipId ?? proposal.slip?.id, title: proposal.slip?.title };
  }

  const pending = (items) => all(items).filter((item) => (item.status ?? item.outcome ?? 'pending') === 'pending');
  const proposalId = (item) => item.proposalId ?? item.id;
  const statusOf = (slip) => slip.state || 'active';
  const when = (value) => {
    const date = new Date(value);
    return value == null || Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(uiLang, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  };
  const displayValue = (value) => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);

  function renderSlips() {
    const domains = unique([...all(graphData().nodes).map(domainOf), ...slipItems.map(domainOf), slipFilters.domain]).sort();
    const tags = unique([...(slipTagList || []), ...slipItems.flatMap((item) => tagsOf(item.tags)),
      ...all(graphData().nodes).filter((node) => vaultOf(node) === slipFilters.vault).flatMap((node) => tagsOf(node.tags)), slipFilters.tag]).sort();
    slipTagList = tags;
    const filter = (name, label, options) => field(label, select(name, options, slipFilters[name], {
      onchange: (event) => changeSlipFilter(name, event.target.value),
    }));
    const canWrite = mode === 'live' || mode === 'static';
    $('slips').replaceChildren(
      heading('slips', t('slips.eyebrow'), t('slips.title'), t('slips.subtitle'),
        button(t('slips.newSlip'), () => slipDialog(), { className: 'primary', icon: 'add', disabled: !canWrite })),
      el('div', { className: 'split index-split' }, [
        el('div', { className: 'stack' }, [
          panel(t('slips.filtersTitle'), [el('div', { className: 'filter-grid' }, [
            field(t('slips.search'), input('q', slipFilters.q, { id: 'slip-search', type: 'search', placeholder: t('slips.searchPlaceholder'),
              oninput: (event) => changeSlipFilter('q', event.target.value, true) }), true),
            filter('vault', t('slips.filterVault'), vaultNames()),
            filter('state', t('slips.filterState'), ['active', 'superseded', 'archived']),
            filter('kind', t('slips.filterKind'), [['', t('atlas.allKinds')], ...kinds]),
            filter('domain', t('slips.filterDomain'), [['', t('atlas.allDomains')], ...domains]),
            field(t('slips.filterTag'), input('tag', slipFilters.tag, {
              list: 'slip-tags', placeholder: t('slips.anyTag'), onchange: (event) => changeSlipFilter('tag', clean(event.target.value)),
            }), true),
            el('datalist', { id: 'slip-tags' }, tags.map((tag) => el('option', { value: tag }))),
          ])], 'slips'),
          el('section', { className: 'panel' }, [
            el('header', { className: 'panel-heading' }, [el('h2', { text: t('slips.listTitle') }), el('span', { id: 'slip-count', className: 'technical', role: 'status' })]),
            el('div', { id: 'slip-list', className: 'index-list' }),
          ]),
          panel(t('slips.proposalInbox'), [
            ...(pending(state.proposals).length ? pending(state.proposals).map((proposal) => {
              const slip = proposalSlip(proposal);
              return button((proposal.candidate?.title || slip.title || 'Slip #' + slip.id) + ' / ' + slip.vault,
                () => proposal.create ? reviewNewProposal(proposal) : showSlip(slip).catch((error) => notify(error.message)));
            }) : [empty(t('slips.noProposals'))]),
          ]),
        ]),
        el('div', { id: 'slip-inspector' }),
      ]),
    );
    updateIndexList();
    renderInspector();
  }

  function updateIndexList() {
    const target = $('slip-list');
    if (!target) return;
    $('slip-count').textContent = fmt.format(slipItems.length) + (slipCursor == null ? '' : '+');
    target.replaceChildren(...(slipItems.length ? slipItems.map((slip) => el('button', {
      type: 'button', className: 'index-row',
      'aria-pressed': String(selectedSlip != null && keyOf(selectedSlip) === keyOf(slip)),
      onclick: () => showSlip(slip, false).catch((error) => notify(error.message)),
    }, [mono(vaultOf(slip) + ' #' + slip.id + ' / rev ' + revOf(slip)),
      el('strong', { text: titleOf(slip) }),
      el('div', { className: 'badges' }, [badge(enumLabel(slip.kind)), badge(domainOf(slip)),
        flag(slip, 'humanVerified', 'human_verified') && badge(t('graph.legendVerified'), 'good'),
        slip.pinned && badge(t('slips.pinned'), 'accent')]),
    ])) : [empty(t('slips.noMatches'))]));
    if (slipCursor != null) {
      target.append(el('div', { className: 'panel-body' }, action(t('slips.loadMore'), () => loadIndex(true))));
    }
  }

  function staticDetail(slip) {
    const key = keyOf(slip);
    const existing = state.detailsByKey[key];
    if (existing) return existing;
    const item = staticSlips().find((candidate) => keyOf(candidate) === key);
    if (!item) throw new Error(localText('This slip is unavailable in the static workspace.', 'Bu kayıt statik çalışma alanında yok.'));
    return { slip: item, revisions: [item], proposals: [], edges: [] };
  }

  async function showSlip(slip, navigateTo = true) {
    const ref = { ...slip, vault: vaultOf(slip) };
    const version = ++slipDetailVersion;
    selectedSlip = ref;
    slipDetails = null;
    revision = null;
    if (navigateTo) {
      const changed = slipFilters.vault !== ref.vault;
      if (changed) slipFilters = { vault: ref.vault, state: 'active', kind: '', domain: '', tag: '', q: '' };
      navigate('slips', active !== 'slips');
      if (changed) loadIndex().catch((error) => notify(error.message));
    } else {
      markSlipSelection();
      renderInspector();
    }
    try {
      const result = mode === 'live' ? await api(slipPath(ref)) : staticDetail(ref);
      if (version !== slipDetailVersion || keyOf(selectedSlip) !== keyOf(ref)) return;
      slipDetails = result;
      revision = revOf(result.slip);
      if (active === 'slips') renderInspector(true);
    } catch (error) {
      if (version !== slipDetailVersion) return;
      selectedSlip = null;
      if (active === 'slips') {
        markSlipSelection();
        renderInspector();
      }
      throw error;
    }
  }

  function markSlipSelection() {
    $('slip-list')?.querySelectorAll('.index-row').forEach((row, index) =>
      row.setAttribute('aria-pressed', String(Boolean(selectedSlip && slipItems[index] && keyOf(selectedSlip) === keyOf(slipItems[index])))));
  }

  function revisionContent(item) {
    return { ...(item?.body || {}), ...(item || {}) };
  }

  function originLabel(item) {
    const source = item?.origin || item?.provenance || item || {};
    const harness = source.sourceHarness ?? source.harness ?? source.sourceActor;
    const session = source.sourceSessionId ?? source.sessionId;
    const turn = source.sourceTurn ?? source.turnIndex ?? source.turn;
    return [harness, session, turn != null ? localText('turn #', 'tur #') + turn : ''].filter(Boolean).join(' / ');
  }

  function inspectorText(item) {
    const value = revisionContent(item);
    return [value.text || '', value.fix ? t('slips.fieldFix') + '\n' + value.fix : '',
      value.rationale ? t('slips.fieldRationale') + '\n' + value.rationale : '',
      value.alternatives ? localText('Alternatives', 'Seçenekler') + '\n' + value.alternatives : ''].filter(Boolean).join('\n\n');
  }

  function renderInspector(moveFocus = false) {
    const target = $('slip-inspector');
    if (!target) return;
    if (!slipDetails) {
      target.replaceChildren(panel(t('slips.inspectorTitle'), [empty(selectedSlip ? t('slips.openingSlip') : t('slips.selectToInspect'))], 'slips'));
      return;
    }
    const { slip, revisions, proposals, edges } = slipDetails;
    const head = revOf(slip);
    const history = new Map(all(revisions).map((item) => [Number(item.rev ?? item.revision), item]));
    history.set(head, slip);
    const available = [...history.keys()].filter(Number.isFinite).sort((a, b) => a - b);
    const selected = history.get(revision) || slip;
    const value = revisionContent(selected);
    const viewingHead = revision === head;
    const distinctTags = (item) => tagsOf(item.tags).filter((tag) => tag !== (item.kind || slip.kind) && tag !== domainOf(item));
    const revCounterNode = mono(t('slips.revCounter', { rev: revision, head }));
    const titleNode = el('h3', { id: 'inspected-title', tabindex: '-1', text: titleOf(value) });
    const badgesNode = el('div', { className: 'badges' });
    const originHost = el('div', {});
    const previewNode = preview(inspectorText(value), localText("Revision text", "Sürüm metni"));
    const actionsNode = el('div', { className: 'actions' });
    let verifiedInput = null;
    const verifiedSwitch = check('verified', t('slips.humanVerified'), flag(value, 'humanVerified', 'human_verified'), {
      switch: true, disabled: !viewingHead, change: async (event) => {
        const control = event.currentTarget;
        const checked = control.checked;
        control.disabled = true;
        try {
          await changeSlip(slip, 'edit', { ifRev: head, humanVerified: checked, actor: 'human' });
        } catch (error) {
          control.checked = !checked;
          notify(error.message);
        } finally {
          control.disabled = revision !== head;
        }
      },
    });
    verifiedInput = verifiedSwitch.querySelector('input');

    function syncRevisionView() {
      const cur = history.get(revision) || slip;
      const curVal = revisionContent(cur);
      const isHead = revision === head;
      revCounterNode.textContent = t('slips.revCounter', { rev: revision, head });
      slider.setAttribute('aria-valuetext', t('slips.revCounter', { rev: revision, head }));
      titleNode.textContent = titleOf(curVal);
      badgesNode.replaceChildren(
        badge(enumLabel(curVal.kind || slip.kind)),
        badge(domainOf(curVal)),
        ...distinctTags(curVal).map((tag) => badge(tag)),
      );
      originHost.replaceChildren(originLabel(curVal) ? mono(originLabel(curVal)) : empty(t('slips.noProvenance')));
      previewNode.textContent = inspectorText(curVal);
      actionsNode.replaceChildren(
        ...(isHead ? [
          button(t('slips.editSlip'), () => slipDialog(slip), { className: 'primary' }),
          button(t('slips.addLink'), () => linkDialog(slip)),
          ...(statusOf(slip) === 'active' ? [button(t('slips.archive'), () => confirmArchive(slip))] : []),
        ] : [action(t('slips.restoreRev', { rev: revision, next: head+1 }), () => changeSlip(slip, 'undo', { toRev: revision, ifRev: head }), { className: 'primary' })]),
      );
      if (verifiedInput) {
        verifiedInput.checked = flag(curVal, 'humanVerified', 'human_verified');
        verifiedInput.disabled = !isHead;
      }
    }

    const slider = el('input', { type: 'range', min: 0, max: available.length - 1, step: 1,
      value: Math.max(0, available.indexOf(revision)), id: 'revision-slider', disabled: available.length <= 1,
      'aria-valuetext': t('slips.revCounter', { rev: revision, head }) });
    slider.addEventListener('input', () => {
      revision = available[Number(slider.value)];
      syncRevisionView();
    });
    syncRevisionView();
    const filteredProposals = pending([...all(proposals), ...pending(state.proposals).filter((item) => keyOf(proposalSlip(item)) === keyOf(slip))]);
    const distinct = [...new Map(filteredProposals.map((item) => [proposalId(item), item])).values()];
    target.replaceChildren(panel(t('slips.inspectorTitle'), [
      el('header', {}, [mono(vaultOf(slip) + ' #' + slip.id + ' / ' + statusOf(slip)),
        titleNode,
        badgesNode,
      ]),
      el('div', { className: 'budget-control' }, [
        el('label', { for: 'revision-slider', text: t('slips.revisionHistory') }),
        revCounterNode, slider,
        el('div', { className: 'range-ends technical' }, [el('span', { text: 'rev ' + available[0] }), el('span', { text: 'rev ' + head })]),
      ]),
      originHost,
      previewNode,
      actionsNode,
      verifiedSwitch,
      ...(all(edges).length ? [el('details', {}, [
        el('summary', { text: t('slips.lineageLinks', { count: edges.length }) }),
        el('ul', { className: 'report-list' }, edges.map((edge) => {
          const other = String(edge.fromId) === String(slip.id) ? edge.toId : edge.fromId;
          return el('li', {}, [action((edge.edgeKind || 'Link') + ' / #' + other, () => showSlip({ vault: vaultOf(slip), id: other }))]);
        })),
      ])] : []),
      ...distinct.map((proposal) => proposalDiff(proposal, history.get(Number(proposal.baseRev)), slip)),
    ], 'slips'));
    if (moveFocus && !target.contains(document.activeElement) && document.activeElement?.closest('#slips')) {
      $('inspected-title').focus({ preventScroll: true });
    }
  }

  function diffColumn(label, item, other, modifier) {
    const value = inspectorText(item);
    const lines = value.split('\n');
    const compared = new Set(inspectorText(other).split('\n'));
    return el('section', {}, [el('h4', { text: label }), item ? [
      mono(item.title || item.label || ''), mono([item.kind, item.domain, tagsOf(item.tags).join(', '), item.state].filter(Boolean).join(' / ')),
      el('pre', { className: 'preview', tabindex: '0', role: 'region', 'aria-label': label + ' text' },
        lines.map((line, index) => el('span', { className: line && !compared.has(line) ? modifier : '',
          text: line + (index === lines.length - 1 ? '' : '\n') }))),
    ] : [empty(localText("No revision recorded.", "Sürüm kaydedilmemiş."))]]);
  }

  function proposalDiff(proposal, base, head) {
    const candidate = proposal.candidate ?? proposal.patch ?? proposal.proposed ?? {};
    const baseline = base || (proposal.create ? null : head);
    const proposed = { ...revisionContent(baseline), ...(candidate.body || {}), ...candidate };
    const stale = !proposal.create && (Number(proposal.baseRev) !== revOf(head) || Boolean(proposal.stale));
    const defEdges = all(proposal.deferredEdges);
    return el('section', { className: 'stack proposal' }, [
      el('header', {}, [el('h3', { text: t('slips.agentProposal') }),
        mono([originLabel(proposal), stale ? localText("Head changed since the proposal", "Öneriden sonra kayıt değişti") : 'Base rev ' + (proposal.baseRev ?? 0)].filter(Boolean).join(' / '))]),
      el('div', { className: 'three-way' }, [
        diffColumn(localText("Base", "Temel sürüm"), base, proposed, 'diff-remove'),
        diffColumn(localText("Current Head", "Güncel sürüm"), head, base, 'diff-add'),
        diffColumn(localText("Agent Proposal", "Ajan önerisi"), proposed, baseline, 'diff-add'),
      ]),
      ...(defEdges.length ? [el('div', { className: 'stack' }, [
        el('h4', { text: localText('Deferred links on approval (', 'Onay bekleyen bağlantılar (') + defEdges.length + ')' }),
        el('ul', { className: 'report-list' }, defEdges.map((edge) =>
          el('li', {}, [mono('#' + edge.fromId + ' -> #' + edge.toId + ' (' + (edge.edgeKind || 'relates_to') + (edge.label ? ': ' + edge.label : '') + (edge.requiresCompanionApproval ? ', waits for companion approval' : '') + ')')]))),
      ])] : []),
      el('div', { className: 'actions' }, [
        action(t('identity.approve'), () => decideProposal(proposal, 'accepted'), { className: 'primary', disabled: stale }),
        action(t('identity.reject'), () => decideProposal(proposal, 'rejected')),
      ]),
    ]);
  }

  function reviewNewProposal(proposal) {
    modal(t('slips.reviewNew'), proposalDiff(proposal, null, null));
  }

  function staticStoreSlip(slip, previous) {
    const vault = vaultOf(slip);
    const key = keyOf(slip);
    const items = all(Object.hasOwn(state.slipsByVault, vault) ? state.slipsByVault[vault] : []);
    state.slipsByVault[vault] = [...items.filter((item) => String(item.id) !== String(slip.id)), slip];
    const before = previous || state.detailsByKey[key];
    const revisions = all(before?.revisions).filter((item) => Number(item.rev) !== revOf(slip));
    const edges = all(before?.edges);
    state.detailsByKey[key] = { slip, revisions: [...revisions, slip], edges, proposals: all(before?.proposals) };
    state.graph = { ...graphData(), nodes: [...all(graphData().nodes).filter((node) => keyOf(node) !== key), slip] };
    return slip;
  }

  function requireWrite() {
    if (state.offTheRecord) throw new Error(localText("Turn off the off-the-record latch to change stored memory.", "Kayıtları değiştirmek için kayıt dışı modunu kapatın."));
    if (mode !== 'live' && mode !== 'static') throw new Error(localText("Open a workspace to make changes.", "Değişiklik yapmak için bir çalışma alanı açın."));
  }

  const localUuid = (prefix) => prefix + (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(++localId));

  function newStaticSlip(payload, origin = null, forceCreate = false) {
    const vault = payload.vault;
    const id = Math.max(0, ...staticSlips().filter((item) => vaultOf(item) === vault).map((item) => Number(item.id) || 0),
      ...all(state.proposals).filter((item) => vaultOf(item) === vault).map((item) => Number(item.memoryId) || 0)) + 1;
    const draft = { ...payload, id, title: payload.title || payload.text.slice(0, 96), headRev: 1, rev: 1, state: 'active',
      repeatCount: 1, hitCount: 0, createdAt: Date.now(), origin: origin || { sourceActor: payload.actor, sourceHarness: 'studio' } };
    if (payload.actor === 'agent' && !forceCreate) {
      const proposal = { proposalId: localUuid('proposal-'), vault, memoryId: id, baseRev: 0, create: true,
        candidate: draft, status: 'pending', origin: draft.origin };
      state.proposals = [proposal, ...all(state.proposals)];
      return { action: 'proposed', proposal };
    }
    return { action: 'inserted', slip: staticStoreSlip(draft) };
  }

  function staticChange(slip, operation, payload) {
    const detail = staticDetail(slip);
    const head = detail.slip;
    if (revOf(head) !== payload.ifRev) throw new Error(localText("The slip head changed. Reopen the inspector and review the current revision.", "Kayıt değişti. İnceleyiciyi açıp güncel sürümü kontrol edin."));
    const nextRev = revOf(head) + 1;
    const source = operation === 'undo' ? all(detail.revisions).find((item) => Number(item.rev) === payload.toRev) : payload;
    if (!source) throw new Error(localText("The requested revision is unavailable.", "İstenen sürüm bulunamadı."));
    const changes = operation === 'archive' ? { state: 'archived' } : revisionContent(source);
    const draft = { ...head, ...changes, id: head.id, vault: vaultOf(head), rev: nextRev, headRev: nextRev,
      humanVerified: operation === 'undo' ? flag(head, 'humanVerified', 'human_verified') : changes.humanVerified ?? head.humanVerified,
      legacyLocked: head.legacyLocked, origin: { sourceActor: payload.actor || 'human', sourceHarness: 'studio' }, updatedAt: Date.now() };
    if (payload.actor === 'agent' && (flag(head, 'humanVerified', 'human_verified') || flag(head, 'legacyLocked', 'legacy_locked'))) {
      const proposal = { proposalId: localUuid('proposal-'), vault: vaultOf(head), memoryId: head.id, baseRev: revOf(head),
        currentHeadRev: revOf(head), candidate: draft, status: 'pending', origin: draft.origin };
      state.proposals = [proposal, ...all(state.proposals)];
      return { action: 'proposed', slip: head, proposal };
    }
    return { action: operation === 'undo' ? 'restored' : operation === 'archive' ? 'archived' : 'updated', slip: staticStoreSlip(draft, detail) };
  }

  async function refreshMemory() {
    if (mode === 'live') {
      const [graph, proposals, hygiene] = await Promise.all([api('/graph'), api('/proposals'), api('/hygiene')]);
      state.graph = normalizeGraph(graph);
      state.proposals = all(proposals.proposals);
      state.hygiene = hygiene;
    }
    if (pack) {
      pack = null;
      renderPack();
    }
    renderAtlas();
    rebuildGraph();
    await loadIndex();
  }

  async function refreshInspector(ref, follow = true) {
    if (active === 'slips') {
      renderSlips();
      if (follow && ref && (!selectedSlip || keyOf(selectedSlip) === keyOf(ref))) await showSlip(ref, false);
    }
  }

  async function changeSlip(slip, operation, payload) {
    requireWrite();
    const route = slipPath(slip) + (operation === 'edit' ? '' : '/' + operation);
    const result = mode === 'live' ? await api(route, operation === 'edit' ? 'PATCH' : 'POST', payload) : staticChange(slip, operation, payload);
    await refreshMemory();
    await refreshInspector(result.slip || slip);
    notify(result.action === 'proposed' ? localText("Proposal queued for review.", "Öneri inceleme sırasına alındı.") : localText('Slip ' + result.action + '.', 'Kayıt güncellendi.'));
    return result;
  }

  function confirmArchive(slip) {
    modal(t('slips.archiveTitle'), el('div', { className: 'stack' }, [
      text(titleOf(slip)),
      action(t('slips.archiveTitle'), async () => {
        await changeSlip(slip, 'archive', { ifRev: revOf(slip) });
        closeModal();
      }, { className: 'danger-button' }),
    ]));
  }

  function slipDialog(slip) {
    const editing = Boolean(slip);
    const current = slip || {};
    modal(editing ? t('slips.editSlip') : t('slips.newSlip'), form([
      ...(editing ? [el('p', { className: 'technical span-all', text: vaultOf(slip) + ' #' + slip.id + ' / --if-rev ' + revOf(slip) })] : []),
      field(t('slips.fieldTitle'), input('title', current.title, { maxlength: 96, required: editing, autofocus: true }), true),
      field(t('slips.fieldText'), area('text', current.text, { required: true, minlength: 3, maxlength: 8000, rows: 5 }), true),
      ...(!editing ? [field(t('slips.filterVault'), select('vault', vaultNames(), slipFilters.vault))] : []),
      field(t('slips.filterKind'), select('kind', kinds, current.kind || 'fact')),
      field(t('slips.filterDomain'), input('domain', current.domain || 'general', { maxlength: 96, required: true })),
      field(t('slips.fieldTags'), input('tags', tagsOf(current.tags).join(', '), { placeholder: localText("Comma-separated tags", "Virgülle ayrılmış etiketler") })),
      field(localText("Actor", "Yazar"), select('actor', [['human', localText("Human", "İnsan")], ['agent', localText("Agent (simulate)", "Ajan (benzetim)")]], 'human')),
      field(t('slips.fieldFix'), area('fix', current.fix, { maxlength: 8000 }), true),
      field(t('slips.fieldRationale'), area('rationale', current.rationale, { maxlength: 8000 }), true),
      check('humanVerified', t('slips.humanVerified'), flag(current, 'humanVerified', 'human_verified')),
      check('pinned', t('slips.pinned'), Boolean(current.pinned)),
    ], async (data) => {
      requireWrite();
      const payload = {
        title: clean(data.get('title')), text: clean(data.get('text')), kind: data.get('kind'), domain: clean(data.get('domain')),
        tags: tagsOf(data.get('tags')), fix: clean(data.get('fix')), rationale: clean(data.get('rationale')), actor: data.get('actor'),
        pinned: data.has('pinned'),
      };
      if (payload.text.length < 3) throw new Error(localText("Enter at least three characters of slip text.", "Kayıt için en az üç karakter girin."));
      if (payload.actor === 'human') payload.humanVerified = data.has('humanVerified');
      if (editing) await changeSlip(slip, 'edit', { ...payload, ifRev: revOf(slip) });
      else {
        const values = { ...payload, vault: data.get('vault') };
        const result = mode === 'live' ? await api('/slips', 'POST', values) : newStaticSlip(values);
        await refreshMemory();
        if (result.slip) await showSlip(result.slip);
        else {
          if (result.candidate && mode === 'live') state.profile = await api('/profile');
          navigate(result.candidate ? 'identity' : 'slips');
        }
        notify(result.proposal ? localText("Proposal queued for review.", "Öneri inceleme sırasına alındı.") : result.candidate ? localText("Identity candidate queued.", "Kimlik önerisi sıraya alındı.") : t('slips.savedToast'));
      }
      closeModal();
    }, editing ? t('slips.saveRevision') : t('slips.createSlip')));
  }

  async function decideProposal(proposal, outcome) {
    requireWrite();
    const ref = proposalSlip(proposal);
    if (mode === 'live') {
      const payload = proposal.reviewFingerprint
        ? { outcome, ifReviewFingerprint: proposal.reviewFingerprint }
        : { outcome };
      await api('/proposals/' + pathPart(ref.vault) + '/' + pathPart(proposalId(proposal)) + '/decide', 'POST', payload);
    } else {
      if (!pending(state.proposals).some((item) => proposalId(item) === proposalId(proposal)) &&
          !pending(state.detailsByKey[keyOf(ref)]?.proposals).some((item) => proposalId(item) === proposalId(proposal))) {
        throw new Error(localText("This proposal has already been decided.", "Bu öneri için zaten karar verilmiş."));
      }
      if (outcome === 'accepted') {
        const draft = revisionContent(proposal.candidate);
        if (proposal.create) staticStoreSlip({ ...draft, humanVerified: false });
        else {
          const detail = staticDetail(ref);
          const head = detail.slip;
          if (Number(proposal.baseRev) !== revOf(head)) throw new Error(localText("The head changed after this proposal was written.", "Öneri yazıldıktan sonra kayıt değişti."));
          const next = revOf(head) + 1;
          staticStoreSlip({ ...head, ...draft, vault: vaultOf(head), id: head.id, rev: next, headRev: next,
            humanVerified: head.humanVerified, legacyLocked: head.legacyLocked, origin: proposal.origin || head.origin }, detail);
        }
      }
      state.proposals = all(state.proposals).filter((item) => proposalId(item) !== proposalId(proposal));
      const detail = state.detailsByKey[keyOf(ref)];
      if (detail) detail.proposals = all(detail.proposals).map((item) => proposalId(item) === proposalId(proposal) ? { ...item, status: outcome } : item);
    }
    await refreshMemory();
    if (proposal.create) {
      closeModal();
      if (outcome === 'accepted') await showSlip(ref);
      else renderSlips();
    } else await refreshInspector(ref);
    notify(localText('Proposal ' + outcome + '.', outcome === 'accepted' ? 'Öneri kabul edildi.' : 'Öneri reddedildi.'));
  }

  function linkDialog(source) {
    const choices = all(graphData().nodes).filter((target) => vaultOf(target) === vaultOf(source) && String(target.id) !== String(source.id));
    modal(localText("Add lineage link", "Soy bağlantısı ekle"), choices.length ? form([
      field(localText("Target slip", "Hedef kayıt"), select('to', choices.map((item) => [String(item.id), titleOf(item)]), String(choices[0].id)), true),
      field(localText("Relationship", "İlişki"), select('kind', edgeKinds, 'relates_to')),
      field(localText("Label", "Etiket"), input('label', '', { maxlength: 160 })),
    ], async (data) => {
      requireWrite();
      await saveEdge({ vault: vaultOf(source), fromId: Number(source.id), toId: Number(data.get('to')), edgeKind: data.get('kind'), label: clean(data.get('label')) });
      await refreshInspector(source);
      closeModal();
      notify(localText("Lineage link added.", "Soy bağlantısı eklendi."));
    }, t('slips.addLink')) : empty(localText("This vault has no other slips to link.", "Kasada bağlantı kurulacak başka kayıt yok.")));
  }

  async function saveEdge(payload) {
    if (mode === 'live') await api('/edges', 'POST', payload);
    else {
      const edge = { ...payload, edgeId: localUuid('edge-') };
      const graph = graphData();
      if (all(graph.edges).some((item) => item.vault === edge.vault && Number(item.fromId) === edge.fromId &&
          Number(item.toId) === edge.toId && item.edgeKind === edge.edgeKind)) {
        throw new Error(localText("This lineage link already exists.", "Bu soy bağlantısı zaten var."));
      }
      state.graph = { ...graph, edges: [...all(graph.edges), edge] };
      for (const id of [edge.fromId, edge.toId]) {
        const ref = { id, vault: edge.vault };
        const detail = staticDetail(ref);
        state.detailsByKey[keyOf(ref)] = { ...detail, edges: [...all(detail.edges), edge] };
      }
    }
    await refreshMemory();
  }


  function renderIdentity() {
    const profile = state.profile || {};
    const candidates = pending(profile.candidates);
    $('identity').replaceChildren(
      heading('identity', t('identity.eyebrow'), t('identity.title'), t('identity.subtitle')),
      el('div', { className: 'split' }, [
        panel(localText('Profile card', 'Profil kartı'), [
          check('card', t('identity.enableCard'), Boolean(profile.cardEnabled), { switch: true, change: (event) => applySwitch(event,
            () => updateProfile('/profile/card', 'PATCH', { enabled: event.target.checked }, () => { profile.cardEnabled = event.target.checked; })) }),
          ...(profile.encryptedLocked ? [empty(t('identity.lockedNote'))] : []),
          el('div', { id: 'profile-fields', className: 'stack lined' }, fields.map((key) => {
            const row = profile.fields?.[key] || {};
            const friendly = fieldLabel(key);
            return el('div', { className: 'profile-row' }, [
              el('div', {}, [
                el('h4', { text: friendly }),
                text(row.locked ? t('identity.locked') : displayValue(row.value) || t('identity.notSet')),
              ]),
              check('share-' + key, el('span', { className: 'visually-hidden', text: localText('Share ' + friendly + ' with agents', friendly + ' alanını ajanlarla paylaş') }), Boolean(row.shareWithAgents), {
                switch: true, ariaLabel: localText('Share ' + friendly + ' with agents', friendly + ' alanını ajanlarla paylaş'), disabled: !row.locked && row.value == null,
                change: (event) => {
                  const checked = event.target.checked;
                  const requirePw = mode === 'live' && (row.locked || (checked && (profile.encryptedLocked || profile.cryptoMode === 'passphrase')));
                  if (requirePw) {
                    event.target.checked = !checked;
                    profileShareDialog(key, checked, row.version);
                  } else applySwitch(event, () => updateProfile('/profile/fields/' + key + '/share', 'PATCH', { shareWithAgents: checked, expectedVersion: row.version || 1 },
                    () => { row.shareWithAgents = checked; }));
                },
              }),
              button(t('slips.edit'), () => editProfileField(key, row), { ariaLabel: localText('Edit ' + friendly, friendly + ' alanını düzenle') }),
              el('div', { id: 'edit-field-' + key, className: 'span-all field-editor', hidden: true }),
            ]);
          })),
        ], 'identity'),
        el('div', { className: 'stack' }, [
          panel(t('identity.agentPreview'), profile.agentPreviewMarkdown ? [
            ...(state.offTheRecord ? [empty(localText("Off the record: profile edits and candidate capture are blocked; previously consented read-only fields remain visible.", "Kayıt dışı modunda profil düzenleme ve öneri ekleme kapalıdır. Daha önce paylaşılan alanlar okunabilir."))] : []),
            preview(profile.agentPreviewMarkdown, localText("Exact shared profile Markdown", "Paylaşılan profilin Markdown içeriği")),
            action(t('identity.copyPreview'), () => copy(profile.agentPreviewMarkdown), { icon: 'copy' }),
          ] : [empty(state.offTheRecord ? localText("Off the record: profile edits are blocked and no fields are currently shared.", "Kayıt dışı modunda profil düzenleme kapalıdır. Paylaşılan alan yok.") : t('identity.noVisibleFields'))], 'slips'),
          panel(t('identity.pendingCandidates'), candidates.length ? candidates.map((candidate) => el('article', { className: 'stack' }, [
            el('header', {}, [el('h3', { text: candidate.field }), mono(originLabel(candidate))]),
            text(displayValue(candidate.proposedValue ?? candidate.value)),
            el('div', { className: 'actions' }, [
              button(t('identity.reviewCandidate'), () => profileCandidateDialog(candidate), { className: 'primary' }),
              action(t('identity.reject'), () => decideProfileCandidate(candidate, 'rejected', false)),
            ]),
          ])) : [empty(t('identity.noCandidates'))], 'identity'),
        ]),
      ]),
    );
  }

  async function applySwitch(event, operation) {
    const control = event.currentTarget;
    const checked = control.checked;
    control.disabled = true;
    try {
      await operation();
    } catch (error) {
      control.checked = !checked;
      notify(error.message);
    } finally {
      control.disabled = false;
    }
  }

  function projectStaticProfile() {
    const profile = state.profile;
    const shared = Object.fromEntries([...fields].sort().filter((name) => profile.fields?.[name]?.shareWithAgents &&
      profile.fields[name].value != null).map((name) => [name, profile.fields[name].value]));
    profile.agentPreviewJson = profile.cardEnabled && Object.keys(shared).length ? shared : null;
    profile.agentPreviewMarkdown = profile.agentPreviewJson ? '## Shared profile\n' + JSON.stringify(shared) : '';
  }

  async function updateProfile(route, method, payload, updateStatic) {
    requireWrite();
    const focus = document.activeElement?.getAttribute('name');
    if (mode === 'live') state.profile = await api(route, method, payload);
    else {
      updateStatic();
      projectStaticProfile();
    }
    pack = null;
    renderPack();
    if (active === 'identity') {
      renderIdentity();
      if (focus) $('identity').querySelector('[name="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
    }
  }

  const passphraseField = (required = false) => field(t('sealed.passphrase'), input('passphrase', '', {
    type: 'password', required, maxlength: 256, autocomplete: 'off',
  }), true);

  function profileShareDialog(key, checked, expectedVersion) {
    modal(localText('Share ', 'Paylaş: ') + key, form([passphraseField(true)], async (data, node) => {
      const passphrase = data.get('passphrase');
      node.elements.passphrase.value = '';
      await updateProfile('/profile/fields/' + key + '/share', 'PATCH', {
        shareWithAgents: checked,
        passphrase,
        expectedVersion: expectedVersion || 1,
      });
      closeModal();
    }, localText('Save sharing', 'Paylaşımı kaydet')));
  }

  function editProfileField(key, row) {
    const target = $('edit-field-' + key);
    for (const editor of $('profile-fields').querySelectorAll('.field-editor')) {
      editor.hidden = editor !== target;
      editor.replaceChildren();
    }
    const raw = row.value;
    const structured = key === 'handles' || key === 'hardware';
    const multilineNote = key === 'routine' || key === 'focus';
    const controlLabel = structured
      ? localText("Value (JSON object)", "Değer (JSON nesnesi)")
      : key === 'languages'
        ? localText("Language tags (comma separated)", "Dil etiketleri (virgülle ayrılmış)")
        : fieldLabel(key);
    const valueControl = key === 'age' ? [
      field(t('identity.field.age'), input('age', raw?.value, { type: 'number', min: 0, max: 150, required: true })),
      field(localText("As of", "Tarih"), input('asOf', raw?.asOf, { type: 'date', required: true })),
    ] : [field(controlLabel,
      structured ? area('value', raw == null ? '' : JSON.stringify(raw, null, 2), { required: true, maxlength: 8000 }) :
        multilineNote ? area('value', raw ?? '', {
          required: true,
          maxlength: 320,
          rows: 3,
          placeholder: key === 'routine'
            ? 'e.g. 09:00-12:30 deep engineering | Tue/Thu 14:00-16:00 lectures | async reviews after 17:00'
            : localText("e.g. Shipping Slipdex v0.4 lineage studio & SQLite FTS5 benchmarks", "Ör. Slipdex haritası ve SQLite FTS5 ölçümleri üzerinde çalışıyorum"),
        }) :
        input('value', key === 'languages' && Array.isArray(raw) ? raw.join(', ') : raw ?? '', {
          required: true,
          maxlength: key === 'role' ? 320 : 160,
          type: key === 'email' ? 'email' : 'text',
          placeholder: key === 'role' ? localText("e.g. Principal Systems Engineer & MSc Researcher", "Ör. Sistem mühendisi ve yüksek lisans araştırmacısı") : undefined,
        }), true)];
    const editor = form([
      ...valueControl,
      el('p', { className: 'empty span-all', text: localText("A changed value becomes private until you explicitly consent to share it.", "Değiştirdiğiniz değer, paylaşım için onay verene kadar gizli kalır.") }),
      el('div', { className: 'span-all' }, check('confirmShare', localText("Share this value with agents", "Bu değeri ajanlarla paylaş"), false)),
      ...(mode === 'live' && (state.profile?.encryptedLocked || state.profile?.cryptoMode === 'passphrase') ? [passphraseField(true)] : []),
    ], async (data, node) => {
      let value = clean(data.get('value'));
      if (key === 'role' || key === 'routine' || key === 'focus') {
        value = value.replace(/\s*[\r\n\t]+\s*/g, ' | ').replace(/\s{2,}/g, ' ').trim();
        if (!value || value.length > 320) throw new Error(localText("Enter up to 320 characters.", "En fazla 320 karakter girin."));
      }
      if (key === 'age') value = { value: Number(data.get('age')), asOf: data.get('asOf') };
      if (key === 'languages') value = tagsOf(value);
      if (structured) {
        try {
          value = JSON.parse(value, (name, item) => ['__proto__', 'constructor', 'prototype'].includes(name) ? undefined : item);
        } catch {
          throw new Error(localText("Enter a valid JSON object.", "Geçerli bir JSON nesnesi girin."));
        }
        if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
          throw new Error(localText("Enter a non-empty JSON object.", "Boş olmayan bir JSON nesnesi girin."));
        }
      }
      if (key === 'timezone') {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
        } catch {
          throw new Error(localText("Enter a recognized time zone.", "Geçerli bir saat dilimi girin."));
        }
      }
      if (key === 'languages' && (!value.length || value.length > 16 || value.some((item) => !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(item)))) {
        throw new Error(localText("Enter up to 16 valid language tags.", "En fazla 16 geçerli dil etiketi girin."));
      }
      const confirmShare = data.has('confirmShare');
      const passphrase = data.get('passphrase') || undefined;
      if (node.elements.passphrase) node.elements.passphrase.value = '';
      await updateProfile('/profile/fields/' + key, 'PUT', { value, shareWithAgents: confirmShare, confirmShare, passphrase }, () => {
        state.profile.fields ||= {};
        const unchanged = JSON.stringify(state.profile.fields[key]?.value) === JSON.stringify(value);
        const shareWithAgents = confirmShare || (unchanged && Boolean(row.shareWithAgents));
        state.profile.fields[key] = { value, shareWithAgents, locked: false, version: (row.version || 0) + 1, updatedAt: Date.now() };
      });
      notify(t('identity.fieldSaved'));
    }, t('identity.saveField'));
    target.append(editor, button(t('slips.cancel'), () => {
      target.hidden = true;
      target.replaceChildren();
      target.parentElement.querySelector('button').focus();
    }));
    editor.querySelector('input, textarea')?.focus();
  }

  function profileCandidateDialog(candidate, unlockedPassphrase) {
    const needsPassphrase = mode === 'live' && (state.profile?.encryptedLocked || state.profile?.cryptoMode === 'passphrase');
    if (mode === 'live' && candidate.proposedValue == null && candidate.value == null) {
      modal(localText('Unlock to inspect ', 'İncelemek için kilidi aç: ') + candidate.field, form([
        el('p', { className: 'empty span-all', text: localText("Unlock your profile first to inspect the proposed value before deciding.", "Önerilen değeri incelemek için profilinizin kilidini açın.") }),
        passphraseField(true),
      ], async (data, node) => {
        const passphrase = data.get('passphrase');
        node.elements.passphrase.value = '';
        const unlocked = await api('/profile/unlock', 'POST', { passphrase });
        state.profile = unlocked;
        if (active === 'identity') renderIdentity();
        const id = candidate.candidateId ?? candidate.id;
        const revealed = all(unlocked.candidates).find((item) => (item.candidateId ?? item.id) === id);
        closeModal();
        if (revealed) profileCandidateDialog(revealed, passphrase);
      }, localText("Unlock candidate", "Önerinin kilidini aç")));
      return;
    }
    modal(localText('Review ', 'İncele: ') + candidate.field, form([
      el('div', { className: 'span-all stack' }, [text(displayValue(candidate.proposedValue ?? candidate.value)),
        originLabel(candidate) && mono(originLabel(candidate))]),
      el('div', { className: 'span-all' }, check('share', localText("Share approved value with agents", "Onaylanan değeri ajanlarla paylaş"), false)),
      ...(needsPassphrase && !unlockedPassphrase ? [passphraseField(true)] : []),
    ], async (data, node) => {
      const passphrase = unlockedPassphrase || data.get('passphrase') || undefined;
      if (node.elements.passphrase) node.elements.passphrase.value = '';
      await decideProfileCandidate(candidate, 'approved', data.has('share'), passphrase);
      closeModal();
    }, localText("Approve candidate", "Öneriyi onayla")));
  }

  async function decideProfileCandidate(candidate, outcome, shareWithAgents, passphrase) {
    const id = candidate.candidateId ?? candidate.id;
    await updateProfile('/profile/candidates/' + pathPart(id) + '/decide', 'POST', { outcome, shareWithAgents, passphrase }, () => {
      const profile = state.profile;
      profile.candidates = all(profile.candidates).filter((item) => (item.candidateId ?? item.id) !== id);
      if (outcome === 'approved' && fields.includes(candidate.field)) {
        profile.fields ||= {};
        profile.fields[candidate.field] = { value: candidate.proposedValue ?? candidate.value, shareWithAgents, locked: false };
      }
    });
    notify(localText('Identity candidate ' + outcome + '.', outcome === 'approved' ? 'Kimlik önerisi onaylandı.' : 'Kimlik önerisi reddedildi.'));
  }

  const ttlOptions = () => [['900000', localText("15 minutes", "15 dakika")], ['1800000', localText("30 minutes", "30 dakika")], ['3600000', localText("1 hour", "1 saat")]];
  const expires = (lease) => {
    const value = lease.expiresAt ?? lease.expires_at;
    return typeof value === 'number' ? value : Date.parse(value);
  };

  function renderVaults() {
    const listed = all(state.vaults).filter((vault) => vault.name !== 'sealed-journal');
    const sealed = { name: 'sealed-journal', mode: 'write-only', encryptionTier: 'encrypted', locked: !sealedEntries };
    const canWrite = mode === 'live' || mode === 'static';
    const isEncryptedVaultName = (vName) => all(state.vaults).some((v) => v.name === vName && v.encryptionTier === 'encrypted');
    const leasePwWrap = el('div', { className: 'span-all', hidden: !isEncryptedVaultName('engineering') }, [
      field(localText("Vault passphrase", "Kasa parolası"), input('passphrase', '', { type: 'password', maxlength: 256, autocomplete: 'off' }), true),
    ]);
    const leaseVaultSelect = select('vault', vaultNames(), 'engineering', {
      onchange: (event) => {
        const needPw = mode === 'live' && isEncryptedVaultName(event.target.value);
        leasePwWrap.hidden = !needPw;
        const pwInput = leasePwWrap.querySelector('input');
        if (pwInput) {
          pwInput.required = needPw;
          if (!needPw) pwInput.value = '';
        }
      },
    });
    $('vaults').replaceChildren(
      heading('vaults', t('vaults.eyebrow'), t('vaults.title'), t('vaults.subtitle'),
        button(t('vaults.newVault'), () => vaultDialog(), { icon: 'add', className: 'primary', disabled: !canWrite })),
      el('div', { className: 'split' }, [
        el('div', { className: 'stack' }, [
          panel(t('vaults.policies'), [el('div', { className: 'stack lined' }, [...listed, sealed].map((vault) => el('div', { className: 'row vault-row' }, [
            el('div', { className: 'stack vault-name' }, [el('h3', { text: vault.name }),
              el('div', { className: 'badges' }, [badge(enumLabel(vault.encryptionTier || 'open'), vault.encryptionTier === 'open' ? 'good' : 'accent'),
                badge(enumLabel(vault.mode || 'read-write')), vault.locked && badge(t('identity.locked'))])]),
            vault.name !== 'sealed-journal' && vault.name !== 'personal-profile' && button(t('vaults.editPolicy'), () => vaultDialog(vault)),
          ])))], 'lock'),
          panel(t('vaults.sessionControls'), [
            check('off-record', t('vaults.offRecord'), Boolean(state.offTheRecord), { switch: true, disabled: !canWrite,
              change: (event) => applySwitch(event, () => toggleOffRecord(event.target.checked)) }),
            action(t('vaults.panicLockAll'), async () => {
              lockJournal();
              if (mode === 'live') {
                const result = await api('/leases/panic-lock', 'POST', {});
                state.leases = [];
                notify(localText('Leases and keys cleared', 'Kaldırılan izin ve anahtar sayısı') + ': ' + result.clearedLeases + ' / ' + result.clearedKeys);
              } else {
                state.leases = [];
                notify(localText("All local leases cleared.", "Tüm yerel izinler kaldırıldı."));
              }
              renderVaults();
            }, { className: 'danger-button', icon: 'lock', disabled: !canWrite }),
          ], 'lock'),
          renderJournal(),
        ]),
        el('div', { className: 'stack' }, [
          panel(t('vaults.grantLease'), [form([
            field(t('slips.filterVault'), leaseVaultSelect),
            field(t('vaults.targetSession'), input('sessionId', '*', { maxlength: 128, required: true })),
            field(t('vaults.scope'), select('scope', ['read', 'read-write'], 'read')),
            field(t('vaults.ttl'), select('ttlMs', ttlOptions(), '1800000')),
            leasePwWrap,
          ], async (data, node) => {
            requireWrite();
            const passphrase = data.get('passphrase') || undefined;
            if (node.elements.passphrase) node.elements.passphrase.value = '';
            const payload = { vault: data.get('vault'), sessionId: clean(data.get('sessionId')) || '*',
              scope: data.get('scope'), ttlMs: Number(data.get('ttlMs')), ...(passphrase ? { passphrase } : {}) };
            if (mode === 'live') await api('/leases', 'POST', payload);
            else if (mode === 'static') {
              const grantedAt = Date.now();
              state.leases = [...all(state.leases), { ...payload, grantedAt, expiresAt: grantedAt + payload.ttlMs, leaseId: localUuid('lease-') }];
            } else throw new Error(localText("Open a workspace to grant a lease.", "İzin vermek için çalışma alanı açın."));
            await loadLeases();
            renderLeaseTable();
            notify(localText("Session lease granted.", "Oturum izni verildi."));
          }, t('vaults.grantLease'))], 'lock'),
          panel(t('vaults.activeLeases'), [el('div', { id: 'lease-table' })], 'health'),
        ]),
      ]),
    );
    renderLeaseTable();
  }

  function vaultDialog(vault) {
    const editing = Boolean(vault);
    const defaultMode = vault?.mode || 'on-demand';
    const defaultTier = vault?.encryptionTier || (defaultMode === 'on-demand' ? 'gated' : 'open');
    let tierTouched = editing;
    const tierControl = select('tier', tiers, defaultTier, {
      onchange: () => {
        tierTouched = true;
      },
    });
    const modeControl = select('mode', modes, defaultMode, {
      onchange: (event) => {
        if (!tierTouched) {
          tierControl.value = event.target.value === 'on-demand' ? 'gated' : 'open';
        }
      },
    });
    modal(editing ? localText('Edit ' + vault.name + ' policy', vault.name + ' kasa ilkesini düzenle') : t('vaults.newVault'), form([
      ...(!editing ? [field(t('vaults.vaultName'), input('name', '', { required: true, maxlength: 72, autofocus: true }), true)] : []),
      field(t('vaults.accessMode'), modeControl),
      field(t('vaults.privacyTier'), tierControl),
    ], async (data) => {
      requireWrite();
      const selectedMode = data.get('mode') || 'on-demand';
      const selectedTier = data.get('tier') || (selectedMode === 'on-demand' ? 'gated' : 'open');
      const payload = { mode: selectedMode, encryptionTier: selectedTier };
      const rawName = editing ? vault.name : fold(data.get('name')).trim();
      const name = editing
        ? rawName
        : rawName.startsWith('project:')
          ? 'project:' + rawName.slice('project:'.length).trim().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
          : rawName.replace(/\s+/g, '-');
      const isValidName =
        (/^[a-z0-9][a-z0-9._-]{0,62}$/.test(name) || /^project:[a-z0-9._-]{2,64}$/.test(name)) &&
        name !== 'sealed-journal' &&
        name !== 'personal-profile';
      if (!isValidName) {
        throw new Error(localText("Enter a valid text vault name.", "Geçerli bir metin kasası adı girin."));
      }
      if (mode === 'live') {
        await api('/vaults' + (editing ? '/' + pathPart(name) : ''), editing ? 'PATCH' : 'POST', editing ? payload : { name, ...payload });
        const response = await api('/vaults');
        state.vaults = response.vaults;
        if (response.sealedInitialized !== undefined) {
          state.sealedStatus = { initialized: Boolean(response.sealedInitialized), bootstrapPending: Boolean(response.sealedBootstrapPending) };
        }
      } else if (editing) Object.assign(vault, payload);
      else {
        if (all(state.vaults).some((item) => item.name === name)) throw new Error(localText("A vault with this name already exists.", "Bu adda bir kasa zaten var."));
        state.vaults = [...all(state.vaults), { name, ...payload }];
      }
      closeModal();
      renderVaults();
      notify(editing ? localText("Vault policy saved.", "Kasa ilkesi kaydedildi.") : localText("Vault created.", "Kasa oluşturuldu."));
    }, editing ? localText("Save policy", "İlkeyi kaydet") : t('vaults.newVault')));
  }

  async function loadLeases() {
    if (mode !== 'live') return;
    const result = await api('/leases');
    state.leases = all(result.leases);
    state.offTheRecord = Boolean(result.offTheRecord);
    modeChrome();
  }

  async function toggleOffRecord(enabled) {
    if (mode === 'live') {
      const result = await api('/session/off-the-record', 'POST', { enabled });
      state.offTheRecord = Boolean(result.offTheRecord);
    } else state.offTheRecord = enabled;
    if (state.offTheRecord) lockJournal(false);
    pack = null;
    renderPack();
    modeChrome();
    if (active === 'vaults') {
      renderVaults();
      $('vaults').querySelector('[name="off-record"]')?.focus({ preventScroll: true });
    }
  }

  function renderLeaseTable() {
    const target = $('lease-table');
    if (!target) return;
    clearTimeout(leaseClock);
    leaseTimers = [];
    const leases = all(state.leases).filter((lease) => expires(lease) > Date.now());
    if (!leases.length) {
      target.replaceChildren(empty(t('vaults.noLeases')));
      return;
    }
    target.replaceChildren(el('table', { className: 'lease-table', 'aria-label': t('vaults.activeLeases') }, [
      el('thead', {}, el('tr', {}, [localText("Vault / session", "Kasa / oturum"), t('vaults.scope'), localText("Time left", "Kalan süre"), localText("Action", "İşlem")].map((label) => el('th', { scope: 'col', text: label })))),
      el('tbody', {}, leases.map((lease) => {
        const gauge = meter([[1, 'meter-lease']], localText("Lease time remaining", "İznin kalan süresi"));
        const time = el('time', { className: 'technical' });
        const row = el('tr', {}, [
          el('td', {}, [el('strong', { text: lease.vault }), el('p', { className: 'technical', text: lease.sessionId })]),
          el('td', { text: lease.scope }), el('td', {}, [time, gauge]),
          el('td', {}, action(t('vaults.revoke'), async () => {
            const id = lease.leaseId ?? lease.id;
            if (mode === 'live') await api('/leases/' + pathPart(id), 'DELETE');
            state.leases = all(state.leases).filter((item) => (item.leaseId ?? item.id) !== id);
            renderLeaseTable();
            notify(localText("Session lease revoked.", "Oturum izni kaldırıldı."));
          })),
        ]);
        leaseTimers.push({ lease, gauge, time });
        return row;
      })),
    ]));
    if (active === 'vaults') tickLeases();
  }

  function tickLeases() {
    if (active !== 'vaults') return;
    const now = Date.now();
    if (leaseTimers.some(({ lease }) => expires(lease) <= now)) {
      state.leases = all(state.leases).filter((lease) => expires(lease) > now);
      renderLeaseTable();
      return;
    }
    for (const { lease, gauge, time } of leaseTimers) {
      const end = expires(lease);
      const remaining = Math.max(0, end - now);
      const start = Number(lease.grantedAt ?? lease.createdAt) || end - (lease.ttlMs || 1800000);
      const seconds = Math.ceil(remaining / 1000);
      const label = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      time.textContent = label;
      time.dateTime = 'PT' + seconds + 'S';
      gauge.setAttribute('aria-label', localText(label + ' remaining', 'Kalan süre ' + label));
      gauge.lastElementChild.setAttribute('width', clamp(remaining / Math.max(end - start, 1), 0, 1) * 400);
    }
    leaseClock = setTimeout(tickLeases, 1000);
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const demoPassphrase = 'slipdex-demo-unlock';
  const journalKeyAlgorithm = { name: 'RSA-OAEP', hash: 'SHA-256' };
  let journalKeys = null;

  function randomBytes(size) {
    return crypto.getRandomValues(new Uint8Array(size));
  }

  async function phraseKey(phrase, salt, usage) {
    const seed = await crypto.subtle.importKey('raw', encoder.encode(phrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' },
      seed, { name: 'AES-GCM', length: 256 }, false, [usage]);
  }

  async function initStaticJournal(phrase) {
    const pair = await crypto.subtle.generateKey({ ...journalKeyAlgorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true, ['encrypt', 'decrypt']);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = await phraseKey(phrase, salt, 'encrypt');
    const privateBytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    try {
      const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, privateBytes);
      journalKeys = { publicKey: pair.publicKey, salt, iv, wrapped, keyId: localUuid('local-key-') };
    } finally {
      privateBytes.fill(0);
    }
  }

  async function sealStatic(textValue, receipt = localUuid('sealed-'), capturedAt = Date.now()) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const iv = randomBytes(12);
    try {
      const [encryptedKey, encryptedText] = await Promise.all([
        crypto.subtle.encrypt({ name: 'RSA-OAEP' }, journalKeys.publicKey, rawKey),
        crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(textValue)),
      ]);
      return { receipt, capturedAt, keyId: journalKeys.keyId, iv, encryptedKey, encryptedText };
    } finally {
      rawKey.fill(0);
    }
  }

  async function demoJournalEntry() {
    await initStaticJournal(demoPassphrase);
    return sealStatic('A sealed journal can take a new entry while its contents are locked. This demonstration note opens only with the demo passphrase.', 'sealed-demo-note');
  }

  async function unlockStatic(phrase) {
    if (!journalKeys) throw new Error(localText("Initialize the sealed journal first.", "Önce mühürlü günlüğü başlatın."));
    const key = await phraseKey(phrase, journalKeys.salt, 'decrypt');
    let unpacked;
    try {
      unpacked = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: journalKeys.iv }, key, journalKeys.wrapped));
    } catch {
      throw new Error(localText("The passphrase did not unlock the journal.", "Günlük bu parolayla açılamadı."));
    }
    try {
      const privateKey = await crypto.subtle.importKey('pkcs8', unpacked, journalKeyAlgorithm, false, ['decrypt']);
      return await Promise.all(staticJournal.map(async (entry) => {
        const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, entry.encryptedKey));
        try {
          const contentKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
          const textBytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: entry.iv }, contentKey, entry.encryptedText));
          try {
            return { receipt: entry.receipt, keyId: entry.keyId, capturedAt: entry.capturedAt, text: decoder.decode(textBytes) };
          } finally {
            textBytes.fill(0);
          }
        } finally {
          bytes.fill(0);
        }
      }));
    } finally {
      unpacked.fill(0);
    }
  }

  function lockJournal(render = true) {
    ++sealedEpoch;
    sealedEntries = null;
    const entries = $('sealed-readout');
    if (entries) {
      entries.replaceChildren();
      entries.hidden = true;
    }
    const control = $('journal-passphrase');
    if (control) control.value = '';
    if (render && active === 'vaults') renderVaults();
  }

  function renderJournal() {
    const initialized = Boolean(state.sealedStatus?.initialized);
    const bootstrapPending = Boolean(state.sealedStatus?.bootstrapPending) && !initialized;
    const canCapture = mode === 'live' || (mode === 'static' && Boolean(journalKeys));
    const capture = form([field(t('sealed.privateEntry'), area('text', '', { rows: 3, required: true, maxlength: 16000 }))], async (data, node) => {
      requireWrite();
      const value = clean(data.get('text'));
      if (!value) throw new Error(localText("Enter a journal note.", "Günlük notu girin."));
      let receipt;
      if (mode === 'live') {
        receipt = (await api('/sealed/append', 'POST', { text: value })).receipt;
        if (!state.sealedStatus?.initialized) {
          state.sealedStatus = { initialized: false, bootstrapPending: true };
        }
      } else {
        const entry = await sealStatic(value);
        staticJournal.push(entry);
        receipt = entry.receipt;
      }
      node.reset();
      const receiptNode = $('journal-receipt');
      if (receiptNode) receiptNode.textContent = t('sealed.receipt', { receipt });
    }, t('sealed.sealEntry'), { className: 'stack' });
    const reveal = form([field(t('sealed.passphrase'), input('passphrase', '', {
      type: 'password', id: 'journal-passphrase', required: true, maxlength: 256, autocomplete: 'off',
    }))], async (data, node) => {
      const phrase = data.get('passphrase');
      node.reset();
      const epoch = ++sealedEpoch;
      if (initialized) {
        const entries = mode === 'live' ? (await api('/sealed/unlock', 'POST', { passphrase: phrase })).entries : await unlockStatic(phrase);
        if (epoch !== sealedEpoch || active !== 'vaults' || state.offTheRecord) return;
        sealedEntries = all(entries);
      } else {
        requireWrite();
        if (phrase.length < 8) throw new Error(localText("Use at least eight characters for the journal passphrase.", "Günlük parolası için en az sekiz karakter kullanın."));
        if (mode === 'live') await api('/sealed/init', 'POST', { passphrase: phrase });
        else await initStaticJournal(phrase);
        state.sealedStatus = { initialized: true, bootstrapPending: false };
      }
      if (active === 'vaults') renderVaults();
    }, initialized ? t('sealed.unlockJournal') : t('sealed.initJournal'), { className: 'stack' });
    return panel(t('sealed.title'), [
      empty(sealedEntries
        ? localText("Decrypted entries are visible in this tab until you lock or leave the workbench.", "Şifresi çözülen kayıtlar, kilitleyene veya çalışma alanından ayrılana kadar bu sekmede görünür.")
        : bootstrapPending
          ? localText("Bootstrap entries are sealed on disk. Set a journal passphrase below to finish setup and unlock them.", "İlk kayıtlar diskte mühürlü. Kurulumu tamamlamak ve kayıtları açmak için günlük parolası belirleyin.")
          : localText("Entries can be captured while the journal is locked. The receipt identifies your submission.", "Günlük kilitliyken kayıt ekleyebilirsiniz. Makbuz, eklediğiniz kaydı tanımlar.")),
      ...(canCapture ? [capture, el('p', { className: 'technical', id: 'journal-receipt', role: 'status' })] : []),
      ...(mode !== 'unavailable' ? [sealedEntries ? button(t('sealed.lockJournal'), () => lockJournal(), { className: 'danger-button', icon: 'lock' }) : reveal] : []),
      ...(state.demo && initialized && !sealedEntries ? [text(localText('Demo passphrase: ', 'Demo parolası: ') + demoPassphrase, 'technical')] : []),
      el('div', { id: 'sealed-readout', className: 'stack lined', hidden: !sealedEntries }, sealedEntries ? (
        sealedEntries.length ? sealedEntries.map((entry) => el('article', { className: 'stack' }, [
          mono(entry.receipt + (when(entry.capturedAt) ? ' / ' + when(entry.capturedAt) : '')), preview(entry.text, localText("Decrypted journal entry", "Şifresi çözülmüş günlük kaydı")),
        ])) : [empty(t('sealed.empty'))]) : []),
    ], 'lock');
  }

  function filteredSessions() {
    return all(state.sessions).filter((item) => !sessionFilter || item.harness === sessionFilter);
  }

  async function selectSession(sessionRef) {
    const version = ++timelineVersion;
    if (mode === 'live') {
      const loaded = await api('/sessions/' + pathPart(sessionRef));
      if (version !== timelineVersion) return;
      timeline = loaded;
    } else {
      const staticMap = state.sessionTimelines || {};
      const found = staticMap[sessionRef] || all(state.sessions).find((item) => item.sessionId === sessionRef);
      if (!found) throw new Error(localText("Session timeline is unavailable in this workspace.", "Bu çalışma alanında oturum zaman çizelgesi yok."));
      timeline = found.turns ? found : { ...found, turns: [] };
    }
    if (active === 'sessions') renderSessions();
  }

  function buildStaticForkCapsule(sessionData, upToTurn, branchGoal, vault, budget) {
    const turns = all(sessionData.turns).filter((item) => Number(item.turnIndex) <= upToTurn);
    const touched = unique(turns.flatMap((item) => all(item.filesTouched)));
    const related = rrf(staticSlips().filter((slip) => vaultOf(slip) === vault && statusOf(slip) === 'active'),
      [branchGoal, sessionData.title, ...turns.map((t) => t.summary || t.textPreview || '')].join(' ')).slice(0, 5);
    const agyLink = sessionData.harness === 'antigravity' ? '\n- Source Link: conversation://' + sessionData.sessionId : '';
    const turnLines = turns.map((t) => '- **Turn #' + t.turnIndex + ' (' + t.role + '):** ' + (t.summary || t.textPreview || '')).join('\n');
    const slipLines = related.length
      ? related.map((s) => '- `' + keyOf(s) + '` **' + titleOf(s) + '**: ' + (s.text || '')).join('\n')
      : '- No active vault slips matched.';
    const starterPrompt = [
      'Continue from ' + sessionData.harness + ' session ' + sessionData.sessionId + ' at Turn #' + upToTurn + '.',
      branchGoal ? 'Branch Goal: ' + branchGoal : 'Branch Goal: Explore clean alternative implementation path.',
      touched.length ? 'Files in scope: ' + touched.join(', ') : '',
      'Preserve verified constraints from the attached Slipdex Fork Capsule.',
    ].filter(Boolean).join('\n');
    const markdown = [
      '# Session Fork Capsule',
      '- Source Session: `' + sessionData.sessionId + '` (`' + sessionData.harness + '`, up to Turn `#' + upToTurn + '`, budget `' + budget + '` tokens)' + agyLink,
      branchGoal ? '- Branch Goal: ' + branchGoal : '',
      '## Condensed Timeline (Turns 1..' + upToTurn + ')',
      turnLines || '- No turns recorded.',
      '## Touched Files',
      touched.length ? touched.map((f) => '- `' + f + '`').join('\n') : '- None recorded.',
      '## Relevant Slipdex Context Pack',
      slipLines,
      '## Ready-to-Paste Starter Prompt',
      '```text\n' + starterPrompt + '\n```',
    ].filter(Boolean).join('\n\n');
    return {
      sessionId: sessionData.sessionId,
      harness: sessionData.harness,
      upToTurn,
      markdown,
      starterPrompt,
    };
  }

  function distillDialog(sessionData, turn) {
    const defaultText = clean(turn.textPreview || turn.summary || '');
    modal(localText('Distill Turn #' + turn.turnIndex + ' to slip', 'Tur #' + turn.turnIndex + ' kaydını oluştur'), form([
      el('p', { className: 'technical span-all', text: sessionData.harness + ' / ' + sessionData.sessionId + ' / turn #' + turn.turnIndex }),
      field(t('slips.fieldTitle'), input('title', clean(turn.summary).slice(0, 96), { maxlength: 96, required: true, autofocus: true }), true),
      field(t('slips.fieldText'), area('text', defaultText.length >= 15 ? defaultText : defaultText + ' (distilled session insight)', { rows: 4, required: true, minlength: 3, maxlength: 8000 }), true),
      field(t('slips.filterVault'), select('vault', vaultNames(), 'engineering')),
      field(t('slips.filterKind'), select('kind', kinds, 'decision')),
      field(t('slips.filterDomain'), input('domain', 'general', { maxlength: 64, required: true })),
      field(t('slips.fieldTags'), input('tags', sessionData.harness, { placeholder: localText("Comma-separated tags", "Virgülle ayrılmış etiketler") })),
      field(localText("Fix (optional)", "Çözüm (isteğe bağlı)"), input('fix', '', { maxlength: 2000 }), true),
      field(localText("Rationale (optional)", "Gerekçe (isteğe bağlı)"), input('rationale', '', { maxlength: 2000 }), true),
    ], async (data) => {
      requireWrite();
      const payload = {
        turnIndex: Number(turn.turnIndex),
        vault: data.get('vault'),
        kind: data.get('kind'),
        domain: clean(data.get('domain')) || 'general',
        customTitle: clean(data.get('title')),
        customText: clean(data.get('text')),
        fix: clean(data.get('fix')) || undefined,
        rationale: clean(data.get('rationale')) || undefined,
        tags: tagsOf(data.get('tags')),
      };
      let created;
      if (mode === 'live') {
        const res = await api('/sessions/' + pathPart(sessionData.sessionId) + '/distill', 'POST', payload);
        created = res.slip;
      } else {
        const origin = {
          sourceActor: 'human',
          sourceSessionId: sessionData.sessionId,
          sourceHarness: sessionData.harness,
          sourceTurn: String(turn.turnIndex),
        };
        created = newStaticSlip({
          vault: payload.vault,
          title: payload.customTitle,
          text: payload.customText,
          kind: payload.kind,
          domain: payload.domain,
          fix: payload.fix,
          rationale: payload.rationale,
          tags: payload.tags,
          actor: 'human',
        }, origin, true).slip;
        turn.linkedSlips = [...all(turn.linkedSlips), { id: created.id, vault: payload.vault, title: created.title }];
      }
      await refreshMemory();
      closeModal();
      notify(localText('Distilled turn #' + turn.turnIndex + ' to slip.', 'Tur #' + turn.turnIndex + ' kayda dönüştürüldü.'));
      if (created) await showSlip({ ...created, vault: payload.vault });
    }, localText("Save distilled slip", "Kaydı kaydet")));
  }

  function forkDialog(sessionData, turnIndex) {
    const resultHost = el('div', { className: 'stack span-all', hidden: true });
    const f = form([
      el('p', { className: 'technical span-all', text: sessionData.harness + ' / ' + sessionData.sessionId + ' / ' + t('sessions.forkFromTurn', { n: turnIndex }) }),
      field(t('sessions.branchGoal'), input('branchGoal', localText("Explore alternative design without context bloat", "Bağlamı büyütmeden başka bir tasarımı incele"), { maxlength: 240, required: true, autofocus: true }), true),
      field(localText("Vault context", "Kasa bağlamı"), select('vault', vaultNames(), 'engineering')),
      field(localText("Context budget (tokens)", "Bağlam bütçesi (token)"), input('budget', '1000', { type: 'number', min: 200, max: 4000, required: true })),
    ], async (data) => {
      const upToTurn = Number(turnIndex);
      const branchGoal = clean(data.get('branchGoal'));
      const vault = data.get('vault');
      const budget = clamp(Number(data.get('budget')) || 1000, 200, 4000);
      const capsule = mode === 'live'
        ? await api('/sessions/' + pathPart(sessionData.sessionId) + '/fork', 'POST', { upToTurn, branchGoal, vault, budget })
        : buildStaticForkCapsule(sessionData, upToTurn, branchGoal, vault, budget);
      resultHost.hidden = false;
      resultHost.replaceChildren(
        el('h3', { text: t('sessions.compiledTitle') }),
        preview(capsule.markdown, localText("Fork capsule Markdown", "Dallanma kapsülünün Markdown içeriği")),
        el('div', { className: 'actions' }, [
          action(t('sessions.copyCapsule'), () => copy(capsule.markdown), { className: 'primary', icon: 'copy' }),
          action(t('sessions.copyStarter'), () => copy(capsule.starterPrompt), { icon: 'copy' }),
          button(t('sessions.downloadMd'), () => download('fork-' + sessionData.sessionId + '-turn-' + upToTurn + '.md', capsule.markdown, 'text/markdown'), { icon: 'download' }),
        ]),
      );
    }, t('sessions.compileCapsule'));
    modal(t('sessions.forkFromTurn', { n: turnIndex }), el('div', { className: 'stack' }, [f, resultHost]));
  }

  function renderSessions() {
    const list = filteredSessions();
    if (!timeline && list.length && mode === 'static') {
      const firstId = list[0].sessionId;
      timeline = state.sessionTimelines?.[firstId] || null;
    }
    $('sessions').replaceChildren(
      heading('sessions', t('sessions.eyebrow'), t('sessions.title'), t('sessions.subtitle')),
      el('div', { className: 'bench-toolbar' }, [
        el('div', { className: 'filter-strip', 'aria-label': localText("Harness filter", "Araç filtresi") },
          [['', t('sessions.allHarnesses')], ...harnesses.map((h) => [h, h])].map(([val, label]) => el('button', {
            type: 'button',
            className: 'chip',
            'aria-pressed': String(sessionFilter === val),
            onclick: () => {
              sessionFilter = val;
              renderSessions();
            },
          }, [label]))),
      ]),
      el('div', { className: 'split timeline-split' }, [
        panel(t('sessions.discovered'), list.length ? [
          el('div', { className: 'index-list' }, list.map((session) => el('button', {
            type: 'button',
            className: 'index-row',
            'aria-pressed': String(timeline?.sessionId === session.sessionId),
            onclick: () => selectSession(session.sessionId).catch((error) => notify(error.message)),
          }, [
            mono(session.harness + ' / ' + (session.turnCount ?? all(session.turns).length) + ' turns'),
            el('strong', { text: session.title || session.sessionId }),
            mono(session.sessionId),
          ]))),
        ] : [empty(t('sessions.noSessions'))], 'fork'),
        panel(t('sessions.streamTitle'), timeline ? [
          el('header', {}, [
            mono(timeline.harness + ' / ' + timeline.sessionId),
            el('h3', { text: timeline.title || timeline.sessionId }),
          ]),
          all(timeline.turns).length ? el('div', { className: 'stack lined turn-stream' }, all(timeline.turns).map((turn) => el('article', { className: 'stack turn' }, [
            el('div', { className: 'row' }, [
              badge(localText('Turn #', 'Tur #') + turn.turnIndex, 'accent'),
              badge(turn.role || 'turn'),
              turn.timestamp && mono(when(turn.timestamp)),
            ]),
            turn.summary && el('strong', { text: turn.summary }),
            (turn.textPreview || turn.text) && preview(turn.textPreview || turn.text, 'Turn #' + turn.turnIndex + ' preview'),
            ...(all(turn.filesTouched).length ? [el('div', { className: 'badges' }, all(turn.filesTouched).map((f) => badge(f)))] : []),
            ...(all(turn.linkedSlips).length ? [el('div', { className: 'actions' }, all(turn.linkedSlips).map((linked) =>
              button(localText('Linked ', 'Bağlı kayıt ') + (linked.vault || 'engineering') + '#' + linked.id, () => showSlip({ vault: linked.vault || 'engineering', id: linked.id }))))] : []),
            el('div', { className: 'actions' }, [
              button(t('sessions.distill'), () => distillDialog(timeline, turn), { className: 'primary' }),
              button(t('sessions.forkFromTurn', { n: turn.turnIndex }), () => forkDialog(timeline, turn.turnIndex), { icon: 'fork' }),
            ]),
          ]))) : empty(localText("No turns parsed in this transcript.", "Bu dökümde tur bulunamadı.")),
        ] : [empty(list.length ? t('sessions.selectPrompt') : localText("No sessions loaded.", "Yüklenmiş oturum yok."))], 'fork'),
      ]),
    );
  }

  const installPrompt = 'Install https://github.com/phosphorhouse/slipdex globally with npm install -g git+https://github.com/phosphorhouse/slipdex.git and run slipdex init';
  const openVaults = () => all(state.vaults).filter(v => !['personal-profile', 'sealed-journal'].includes(v.name) &&
    v.mode === 'read-write' && v.encryptionTier === 'open' && !v.locked).map(v => v.name);

  function simulateCleanup(options) {
    const { scope, vault, dryRun } = options;
    const eligible = new Set(scope === 'vault' ? [vault].filter(v => openVaults().includes(v)) : openVaults());
    const cutoff = Date.now() - 90 * 86400000;
    const targets = staticSlips().filter(s => eligible.has(vaultOf(s)) && scope !== 'cache' &&
      (scope === 'all' || (statusOf(s) === 'active' && (scope !== 'stale' || (!s.pinned &&
        Math.max(s.updatedAt || s.createdAt || 0, s.lastAccessedAt || 0) < cutoff)))));
    const keys = new Set(targets.map(keyOf));
    if (!dryRun) {
      if (scope === 'all') {
        for (const name of eligible) state.slipsByVault[name] = [];
        for (const key of keys) delete state.detailsByKey[key];
        state.proposals = all(state.proposals).filter(p => !eligible.has(vaultOf(p)));
        state.leases = [];
      } else {
        for (const slip of targets) staticChange(slip, 'archive', { ifRev: revOf(slip) });
      }
      state.graph.nodes = state.graph.nodes.filter(n => !keys.has(keyOf(n)));
      state.graph.edges = state.graph.edges.filter(e => !keys.has((e.fromVault || e.vault || 'engineering') + ':' + e.fromId) &&
        !keys.has((e.toVault || e.vault || 'engineering') + ':' + e.toId));
      const stale = state.hygiene?.stale;
      if (stale && keys.size) {
        stale.codeGateCandidates = all(stale.codeGateCandidates).filter(s => !keys.has(keyOf(s)));
        stale.contradictionCandidates = all(stale.contradictionCandidates).filter(pair =>
          ![pair.a || pair.left || pair.first, pair.b || pair.right || pair.second].some(s => s && keys.has(keyOf(s))));
      }
      if (scope === 'all') {
        for (const session of Object.values(state.sessionTimelines || {})) {
          for (const turn of all(session?.turns)) turn.linkedSlips = all(turn.linkedSlips).filter(s => !eligible.has(vaultOf(s)));
        }
        sourceReport = doctorReport = bridgeReport = null;
      }
      const audit = state.hygiene?.audit;
      if (audit && keys.size) {
        audit.findings = auditFindings(audit).filter(f => {
          const ref = parseFindingSource(f.source);
          return !ref || !keys.has(keyOf(ref));
        });
        delete audit.score;
        delete audit.summary;
        audit.errors = audit.findings.filter(f => f.severity === 'error').length;
        audit.warnings = audit.findings.filter(f => f.severity === 'warning').length;
      }
    }
    return { mode: 'static-demo', scope, dryRun: Boolean(dryRun), affectedSlips: targets.length,
      ...(scope === 'all' ? { backup: options.createBackup ? 'simulated' : 'disabled' } : {}) };
  }

  async function runCleanup(options) {
    requireWrite();
    cleanReport = mode === 'live' ? await api('/maintenance/clean', 'POST', options) : simulateCleanup(options);
    if (!options.dryRun) {
      selectedSlip = slipDetails = pack = null;
      slipTagList = null;
      slipDetailVersion++;
      if (mode === 'live') {
        await hydrate();
        state.graph = normalizeGraph(state.graph);
        await loadIndex();
      } else slipItems = listStaticSlips();
      renderPack();
      rebuildGraph();
    }
    renderSettings();
    notify(options.dryRun ? localText('Cleanup preview ready.', 'Temizlik önizlemesi hazır.') : localText('Cleanup complete.', 'Temizlik tamamlandı.'));
  }

  function renderSettings() {
    const languages = [['en', 'English'], ['tr', 'Türkçe']];
    const choose = (label, key, options, value, change) => field(t(label), select(key, options, value, {
      onchange: e => change(e.target.value),
    }));
    const toggle = (key, label, value, change) => check(key, t(label), value, { switch: true, change: e => change(e.target.checked) });
    const vaults = openVaults();
    const vault = select('cleanVault', vaults, vaults[0], { disabled: !vaults.length });
    const scope = select('cleanScope', [['cache', localText('Cache', 'Önbellek')], ['stale', localText('Stale entries', 'Eski kayıtlar')]], 'cache');
    const writable = mode === 'live' || mode === 'static';
    const confirmation = input('confirmReset', '', { autocomplete: 'off', spellcheck: 'false' });
    const backup = check('createBackup', t('clean.backupBeforeReset'), true);
    const reset = action(t('clean.fullResetAction'), async () => {
      if (confirmation.value !== 'RESET') return;
      await runCleanup({ scope: 'all', createBackup: backup.querySelector('input').checked, confirmReset: true });
    }, { className: 'danger-button', disabled: true });
    confirmation.addEventListener('input', () => { reset.disabled = !writable || confirmation.value !== 'RESET'; });
    const danger = panel(t('clean.fullResetTitle'), [
      text(localText('Clears all open vaults. Your identity card and sealed journal are preserved.', 'Tüm açık kasaları temizler. Kimlik kartınız ve mühürlü günlüğünüz korunur.')),
      backup, field(t('clean.typeResetConfirm'), confirmation), reset,
    ], 'lock');
    danger.classList.add('danger-zone');
    $('settings').replaceChildren(heading('settings', t('settings.eyebrow'), t('settings.title'), t('settings.subtitle')),
      el('div', { className: 'split settings-layout' }, [
        el('div', { className: 'stack' }, [
          panel(t('settings.languageAppearance'), [
            choose('settings.interfaceLanguage', 'uiLanguage', languages, uiLang, setLanguage),
            choose('settings.theme', 'theme', [['light', t('settings.themeLight')], ['dark', t('settings.themeDark')]], document.documentElement.dataset.theme, toggleTheme),
            toggle('compactSidebar', 'settings.compactSidebar', preferences.compactSidebar, setCompact),
            toggle('reducedMotion', 'settings.reducedMotion', motionReduced(), value => {
              rememberPrefs({ reducedMotion: value }); applyAppearance();
            }),
          ], 'settings'),
          panel(t('settings.agentMemory'), [
            choose('settings.memoryStorageLanguage', 'memoryLanguage', [...languages, ['native', localText('Native language', 'Özgün dil')]], preferences.memoryLanguage, value => rememberPrefs({ memoryLanguage: value }, true)),
            toggle('packAutoSync', 'settings.autoSyncPacks', preferences.packAutoSync !== false, value => rememberPrefs({ packAutoSync: value }, true)),
          ], 'slips'),
          panel(t('settings.shareFriend'), [preview(installPrompt, t('settings.shareFriend')), action(t('settings.copyInstallPrompt'), () => copy(installPrompt), { icon: 'copy' })], 'fork'),
        ]),
        el('div', { className: 'stack' }, [
          panel(t('clean.cacheTitle'), [text(localText('Preview expired cache entries or archive unpinned slips unused for 90 days.', 'Süresi dolan önbelleği önizleyin veya 90 gündür kullanılmayan sabitlenmemiş kayıtları arşivleyin.')),
            field(t('vaults.scope'), scope), el('div', { className: 'actions' }, [
              action(t('clean.previewClean'), () => runCleanup({ scope: scope.value, dryRun: true }), { disabled: !writable }),
              action(t('clean.runClean'), () => runCleanup({ scope: scope.value, dryRun: false }), { disabled: !writable }),
            ])], 'health'),
          panel(t('clean.singleVaultTitle'), [field(t('slips.filterVault'), vault),
            button(t('clean.runClean'), () => {
              const name = vault.value;
              modal(t('clean.singleVaultTitle'), el('div', { className: 'stack' }, [
                text(localText('Archive all active slips in ', 'Tüm etkin kayıtların arşivleneceği kasa: ') + name + '?'),
                el('div', { className: 'actions' }, [button(t('slips.cancel'), closeModal), action(t('clean.runClean'), async () => {
                  await runCleanup({ scope: 'vault', vault: name }); closeModal();
                }, { className: 'danger-button' })]),
              ]));
            }, { disabled: !writable || !vaults.length })], 'lock'),
          danger,
          cleanReport && panel(localText('Cleanup report', 'Temizlik raporu'), [
            text(localText(cleanReport.dryRun ? 'Affected slips in preview' : 'Slips affected', 'Etkilenen kayıt sayısı') +
              ': ' + fmt.format(cleanReport.affectedSlips ?? cleanReport.archivedCount ?? 0)),
            cleanReport.backupDir && mono(cleanReport.backupDir),
            el('details', {}, [el('summary', { text: localText('Report details', 'Rapor ayrıntıları') }),
              preview(JSON.stringify(cleanReport, null, 2), t('clean.cacheTitle'))]),
          ]),
        ]),
      ]));
  }

  let discoveryPending = false;
  let discoveryError = '';
  async function discoverSources(force = false) {
    if (mode !== 'live' || discoveryPending || (!force && (state.discoveredSources || discoveryError))) return;
    discoveryPending = true;
    discoveryError = '';
    try { state.discoveredSources = (await api('/interop/discover')).sources; }
    catch (error) { discoveryError = error.message; }
    finally { discoveryPending = false; if (active === 'hygiene') renderHygiene(); }
  }

  async function migrateSource(source, dryRun) {
    requireWrite();
    const harvest = source.format === 'harvest';
    const payload = harvest ? { since: '30d', dryRun } : { sourcePath: source.path, format: source.format, vault: source.recommendedVault || 'engineering', dryRun };
    if (mode === 'live') sourceReport = await api(harvest ? '/harvest' : '/interop/import', 'POST', payload);
    else {
      const vault = source.recommendedVault || 'engineering';
      const existing = staticSlips().some(s => s.origin?.externalRef === source.id);
      if (!dryRun && !existing) newStaticSlip({ vault, kind: 'fact', domain: 'interop', actor: 'human',
        title: source.label, text: 'Demo import from ' + source.path, tags: [source.format] },
        { sourceActor: 'import', sourceHarness: source.tool, externalRef: source.id });
      sourceReport = { mode: 'static-demo', source: source.label, dryRun, eligible: existing ? 0 : 1, imported: !dryRun && !existing ? 1 : 0 };
    }
    if (!dryRun) await refreshMemory();
    renderHygiene();
    notify(dryRun ? localText('Import preview ready.', 'Aktarım önizlemesi hazır.') : localText('Import complete.', 'Aktarım tamamlandı.'));
  }

  function migrationPanel() {
    const items = all(state.discoveredSources);
    return panel(t('hygiene.migrateTitle'), [
      mode === 'live' && action(t('hygiene.scanLocalTools'), () => discoverSources(true)),
      discoveryError && text(discoveryError, 'form-error'),
      sourceReport && preview(JSON.stringify(sourceReport, null, 2), t('hygiene.migrateTitle')),
      ...(items.length ? items.map(source => el('article', { className: 'source-card' }, [
        el('strong', { text: source.label }), mono(source.path), source.detail && text(source.detail, 'technical'),
        source.format === 'legacy-db' ? mono('slipdex migrate-v1 --source <path>') : el('div', { className: 'actions' }, [
          action(t('hygiene.preview'), () => migrateSource(source, true)),
          action(source.format === 'harvest' ? t('hygiene.harvest30d') : localText('1-Click Import', 'Tek tıkla içe aktar'), () => migrateSource(source, false)),
        ]),
      ])) : [empty(mode === 'live' && !state.discoveredSources && !discoveryError ? t('masthead.openingWorkspace') : t('hygiene.noExternalFiles'))]),
    ], 'fork');
  }

  function auditFindings(audit) {
    if (Array.isArray(audit.findings)) return audit.findings;
    return [...all(audit.errors), ...all(audit.warnings)].map(f => typeof f === 'string' ? { message: f } : f);
  }

  function fixPayload(finding) {
    const ref = parseFindingSource(finding.source);
    if (finding.ruleId === 'BRAIN-008' && finding.source?.endsWith(':current_fts')) return { action: 'rebuild-fts', vault: finding.source.slice(0, -':current_fts'.length) };
    if (!ref) return null;
    const base = { vault: ref.vault, slipId: ref.id };
    if (finding.ruleId === 'BRAIN-006') return { ...base, action: 'prune-broken-files' };
    if (finding.ruleId === 'BRAIN-002') return { ...base, action: 'archive-low-signal' };
    if (finding.ruleId === 'BRAIN-005') {
      const related = parseFindingSource(/with ([^ ]+#\d+)/.exec(finding.message)?.[1]);
      if (related?.vault === ref.vault) return { ...base, action: 'supersede-duplicate', duplicateId: related.id };
    }
    return null;
  }

  async function fixIssues(finding) {
    requireWrite();
    const payload = finding ? fixPayload(finding) : { action: 'fix-all-safe' };
    if (!payload) return;
    if (mode === 'live') doctorReport = await api('/hygiene/fix', 'POST', payload);
    else {
      const audit = state.hygiene.audit;
      const previous = auditFindings(audit);
      const fixed = previous.filter(f => finding ? f === finding : ['BRAIN-008','BRAIN-006','BRAIN-002'].includes(f.ruleId));
      for (const item of fixed) {
        const fix = fixPayload(item);
        if (!fix?.slipId) continue;
        const ref = { id: fix.duplicateId || fix.slipId, vault: fix.vault };
        const slip = staticDetail(ref).slip;
        if (fix.action === 'supersede-duplicate') {
          staticChange(slip, 'edit', { state: 'superseded', supersededBy: fix.slipId, ifRev: revOf(slip) });
          if (!graphData().edges.some(e => e.vault === ref.vault && Number(e.fromId) === fix.slipId &&
              Number(e.toId) === ref.id && e.edgeKind === 'supersedes')) {
            await saveEdge({ vault: ref.vault, fromId: fix.slipId, toId: ref.id, edgeKind: 'supersedes' });
          }
        } else if (fix.action === 'archive-low-signal') {
          staticChange(slip, 'archive', { ifRev: revOf(slip) });
          state.graph.nodes = state.graph.nodes.filter(n => keyOf(n) !== keyOf(slip));
        } else if (fix.action === 'prune-broken-files') {
          staticChange(slip, 'edit', { files: all(slip.files).filter(path => path !== item.snippet), ifRev: revOf(slip) });
        }
      }
      audit.findings = previous.filter(f => !fixed.includes(f));
      audit.errors = audit.findings.filter(f => f.severity === 'error').length;
      audit.warnings = audit.findings.filter(f => f.severity === 'warning').length;
      delete audit.score;
      delete audit.summary;
      doctorReport = { mode: 'static-demo', action: payload.action, fixedCount: fixed.length };
    }
    await refreshMemory();
    renderHygiene();
  }

  function findingPrompt(items) {
    if (!items.length) return localText('No findings require review.', 'İncelenecek bulgu yok.');
    return [localText('Inspect the current slip and its revision before proposing a correction for each finding.', 'Her bulgu için düzeltme önermeden önce güncel kaydı ve sürümünü inceleyin.'),
      ...items.map(f => [f.ruleId, f.source, f.message, f.fix || f.suggestion].filter(Boolean).join(' / '))].join('\n');
  }

  function auditScoreOf(audit) {
    if (!audit) return 100;
    if (typeof audit.score === 'number') return clamp(Math.round(audit.score), 0, 100);
    const errs = auditFindings(audit).filter(f => f.severity === 'error').length;
    const warns = auditFindings(audit).filter(f => f.severity === 'warning').length;
    return clamp(100 - errs * 20 - warns * 5, 0, 100);
  }

  function parseFindingSource(source) {
    const raw = String(source || '').trim();
    const match = raw.match(/^([a-z0-9._:-]+)#(\d+)$/i);
    if (!match) return null;
    return { vault: match[1], id: Number(match[2]) };
  }

  function renderHygiene() {
    const hygiene = state.hygiene || {};
    const audit = hygiene.audit || {};
    const stale = hygiene.stale || {};
    const doctor = hygiene.doctor || state.doctor || {};
    const score = auditScoreOf(audit);
    const scoreTone = score >= 85 ? 'score-good' : score >= 60 ? 'score-warn' : 'score-bad';
    const meterTone = score >= 85 ? 'meter-decisions' : score >= 60 ? 'meter-lease' : 'meter-gotchas';
    const findings = auditFindings(audit);
    const contradictions = all(stale.contradictionCandidates);
    const codeGates = all(stale.codeGateCandidates);

    $('hygiene').replaceChildren(
      heading('hygiene', t('hygiene.eyebrow'), t('hygiene.title'), t('hygiene.subtitle'),
        mode === 'live' ? action(t('hygiene.rerunAudit'), async () => {
          state.hygiene = await api('/hygiene');
          renderHygiene();
          notify(t('hygiene.refreshed'));
        }) : null),
      el('div', { className: 'split' }, [
        el('div', { className: 'stack' }, [
          panel(t('hygiene.healthDoctor'), [
            el('div', { className: 'actions' }, [
              action(t('hygiene.autoFixSafe'), () => fixIssues(), { disabled: !state.hygiene }),
              action(t('hygiene.copyBatchPrompt'), async () => copy(mode === 'live' ? (await api('/hygiene/prompt')).prompt : findingPrompt(findings))),
            ]),
            doctorReport && preview(JSON.stringify(doctorReport, null, 2), t('hygiene.healthDoctor')),
            el('div', { className: 'score-line' }, [
              el('strong', { className: scoreTone, text: score + '/100' }),
              mono((doctor.sqliteVersion ? 'SQLite ' + doctor.sqliteVersion + ' · ' : '') + (doctor.ok === false ? t('hygiene.advisoryActive') : t('hygiene.ftsVerified'))),
            ]),
            audit.summary ? text(localText(audit.summary, (audit.errors || 0) + ' hata, ' + (audit.warnings || 0) + ' uyarı'), 'technical') : null,
            meter([[score / 100, meterTone]], localText('Hygiene score ', 'Sağlık puanı ') + score + '/100'),
            findings.length ? el('ul', { className: 'report-list stack' }, findings.map((item) => {
              const code = item.ruleId || item.rule || item.code || item.severity || 'finding';
              const ref = parseFindingSource(item.source);
              const detailText = [item.message || item.detail || '', item.snippet ? '"' + item.snippet + '"' : ''].filter(Boolean).join(': ');
              const fixBtn = fixPayload(item) ? action(t('hygiene.fix'), () => fixIssues(item)) :
                ['BRAIN-003','BRAIN-004','BRAIN-007','BRAIN-009'].includes(code) ? action(t('hygiene.copyAgentPrompt'), () => copy(findingPrompt([item]))) : null;
              const openBtn = ref ? button(t('hygiene.openId', { id: ref.id }), () => showSlip(ref).catch((error) => notify(error.message))) : null;
              return el('li', { className: 'report-row' }, [
                badge(code, item.severity === 'error' ? 'accent' : ''),
                item.source ? mono(item.source) : null,
                el('span', { className: 'report-text', text: detailText || JSON.stringify(item) }),
                (fixBtn || openBtn) ? el('span', { className: 'button-row' }, [fixBtn, openBtn]) : null,
              ]);
            })) : text(t('hygiene.zeroIssues')),
          ], 'health'),
          panel(t('hygiene.contradictions'), contradictions.length ? contradictions.map((pair) => {
            const left = pair.a || pair.left || pair.first || {};
            const right = pair.b || pair.right || pair.second || {};
            return el('article', { className: 'stack' }, [
              mono((pair.domain || domainOf(left)) + (pair.reason ? ' · ' + pair.reason : ' · Overlapping domain/tags')),
              el('div', { className: 'split' }, [
                el('div', { className: 'stack' }, [
                  badge((left.vault || 'engineering') + '#' + left.id, 'accent'),
                  el('strong', { text: titleOf(left) }),
                  text(left.text || ''),
                  left.id && button(localText('Inspect #', '#') + left.id, () => showSlip({ vault: left.vault || 'engineering', id: left.id })),
                ]),
                el('div', { className: 'stack' }, [
                  badge((right.vault || 'engineering') + '#' + right.id, 'accent'),
                  el('strong', { text: titleOf(right) }),
                  text(right.text || ''),
                  right.id && button(localText('Inspect #', '#') + right.id, () => showSlip({ vault: right.vault || 'engineering', id: right.id })),
                ]),
              ]),
            ]);
          }) : [empty(t('hygiene.noContradictions'))], 'health'),
          panel(t('hygiene.codeGates'), codeGates.length ? codeGates.map((item) => el('div', { className: 'row' }, [
            badge('repeat ' + (item.repeatCount ?? item.repeat_count ?? 2) + 'x', 'accent'),
            el('strong', { text: titleOf(item) }),
            item.id && button(t('graph.openSlip'), () => showSlip({ vault: item.vault || 'engineering', id: item.id })),
          ])) : [empty(t('hygiene.noCodeGates'))], 'slips'),
        ]),
        el('div', { className: 'stack' }, [
          migrationPanel(),
          panel(t('hygiene.bridgeTitle'), [
            form([
              field(t('hygiene.direction'), select('direction', [['export', t('hygiene.exportFrom')], ['import', t('hygiene.importInto')]], 'export')),
              field(t('hygiene.adapterFormat'), select('format', adapters, 'obsidian')),
              field(t('slips.filterVault'), select('vault', vaultNames(), 'engineering')),
              field(t('hygiene.localPath'), input('targetPath', './slipdex-obsidian-export', { required: true, maxlength: 260 }), true),
              check('dryRun', t('hygiene.dryRun'), true),
              check('includeSharedProfile', t('hygiene.includeProfile'), false),
            ], async (data) => {
              const direction = data.get('direction');
              const format = data.get('format');
              const vault = data.get('vault');
              const targetPath = clean(data.get('targetPath'));
              const dryRun = data.has('dryRun');
              if (mode === 'live') {
                bridgeReport = direction === 'export'
                  ? await api('/interop/export', 'POST', { targetPath, format, vault, includeSharedProfile: data.has('includeSharedProfile'), dryRun })
                  : await api('/interop/import', 'POST', { sourcePath: targetPath, format, vault, dryRun });
              } else {
                const count = staticSlips().filter((s) => vaultOf(s) === vault && statusOf(s) === 'active').length;
                bridgeReport = {
                  mode: 'static-preview',
                  direction,
                  format,
                  vault,
                  path: targetPath,
                  dryRun: true,
                  eligibleSlips: count,
                  note: format === 'obsidian' ? 'Generates <id>.md + INDEX.md + JSON Canvas 1.0 memory-graph.canvas' : 'Validated adapter envelope in static preview.',
                };
              }
              renderHygiene();
              notify(localText((dryRun ? 'Dry-run ' : '') + direction + ' completed', (dryRun ? 'Önizleme' : 'Aktarım') + ' tamamlandı') + ' (' + format + ').');
            }, t('hygiene.runBridge')),
            ...(bridgeReport ? [preview(JSON.stringify(bridgeReport, null, 2), localText("Bridge execution report", "Aktarım raporu"))] : []),
          ], 'atlas'),
        ]),
      ]),
    );
  }

  function openCommandPalette() {
    const queryInput = input('palette', '', {
      type: 'search',
      placeholder: t('masthead.palettePlaceholder'),
      autofocus: true,
      'aria-label': localText("Command palette search", "Komut paletinde ara"),
    });
    const resultsBox = el('div', { className: 'stack', role: 'group', 'aria-label': localText("Matching commands and slips", "Eşleşen komutlar ve kayıtlar") });

    const baseCommands = [
      ...workbenches.map(([id]) => ({
        title: t('masthead.goTo', { label: t('nav.' + id) }),
        meta: localText("Workbench", "Çalışma alanı"),
        run: () => { closeModal(); navigate(id, true); },
      })),
      { title: localText("Create new slip", "Yeni kayıt oluştur"), meta: localText("Action", "İşlem"), run: () => slipDialog() },
      { title: localText("Switch light / dark theme", "Açık / koyu temayı değiştir"), meta: localText("Appearance", "Görünüm"), run: () => { closeModal(); toggleTheme(); } },
      { title: localText("Export Obsidian .canvas lineage map", "Obsidian .canvas haritasını dışa aktar"), meta: localText("Export", "Dışa aktar"), run: () => { closeModal(); canvasExport(); } },
    ];

    function updateResults() {
      const q = fold(queryInput.value).trim();
      const slipMatches = all(graphData().nodes)
        .filter((s) => !q || fold(titleOf(s) + ' ' + domainOf(s) + ' ' + tagsOf(s.tags).join(' ')).includes(q))
        .slice(0, 8)
        .map((s) => ({
          title: titleOf(s),
          meta: vaultOf(s) + '#' + s.id + ' · ' + s.kind,
          run: () => { closeModal(); showSlip(s).catch((error) => notify(error.message)); },
        }));
      const cmdMatches = baseCommands.filter((c) => !q || fold(c.title + ' ' + c.meta).includes(q));
      const combined = [...cmdMatches, ...slipMatches].slice(0, 12);
      resultsBox.replaceChildren(...(combined.length ? combined.map((item) => el('button', {
        type: 'button',
        className: 'result-button',
        onclick: item.run,
      }, [el('span', { text: item.title }), mono(item.meta)])) : [empty(t('masthead.paletteEmpty'))]));
    }

    queryInput.addEventListener('input', updateResults);
    queryInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        const first = resultsBox.querySelector('.result-button');
        if (first) {
          event.preventDefault();
          first.click();
        }
      } else if (event.key === 'ArrowDown') {
        const first = resultsBox.querySelector('.result-button');
        if (first) {
          event.preventDefault();
          first.focus();
        }
      }
    });
    resultsBox.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const buttons = [...resultsBox.querySelectorAll('.result-button')];
      const idx = buttons.indexOf(document.activeElement);
      if (idx === -1) return;
      event.preventDefault();
      if (event.key === 'ArrowUp' && idx === 0) queryInput.focus();
      else buttons[(idx + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    });
    updateResults();
    modal(t('masthead.paletteTitle'), el('div', { className: 'stack', 'data-palette': 'true' }, [queryInput, resultsBox]));
    queryInput.focus();
  }

  function init() {
    $('boot-loader').firstElementChild.textContent = t('masthead.loading');
    applyAppearance();
    buildNav();
    const langBox = $('lang-switcher');
    if (langBox) {
      renderLanguageSwitcher();
      langBox.addEventListener('pointerleave', () => {
        delete langBox.dataset.picked;
        langBox.dataset.open = 'false';
      });
      document.addEventListener('pointerdown', (event) => {
        if (!event.target.closest('#lang-switcher')) {
          langBox.dataset.open = 'false';
          delete langBox.dataset.picked;
        }
      });
    }
    $('rail-toggle').addEventListener('click', () => setCompact(!preferences.compactSidebar));
    $('graph-settings-toggle').replaceChildren(icon('settings', 17));
    $('graph-settings-toggle').addEventListener('click', () => toggleGraphSettings($('graph-settings').hidden));
    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('#graph-settings, #graph-settings-toggle')) toggleGraphSettings(false);
    });
    $('graph-search').addEventListener('input', event => { graphQuery = fold(event.target.value.trim()); focusGraph(); });
    reduced.addEventListener('change', applyAppearance);
    $('menu-button').addEventListener('click', () => drawer($('rail').dataset.open !== 'true'));
    $('drawer-shade').addEventListener('click', () => drawer(false, true));
    $('home-button').addEventListener('click', () => navigate('constellation', true));
    $('theme-button').addEventListener('click', toggleTheme);
    $('command-button').addEventListener('click', openCommandPalette);
    $('dialog-close').addEventListener('click', closeModal);
    $('dialog').addEventListener('click', (event) => {
      if (event.target === $('dialog')) closeModal();
    });
    $('canvas-export').addEventListener('click', canvasExport);
    $('pack-budget').addEventListener('input', renderBudget);
    $('pack-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const query = clean($('pack-query').value);
      const budget = clamp(Number($('pack-budget').value) || 1200, 200, 4000);
      const runBtn = $('pack-run');
      runBtn.disabled = true;
      try {
        pack = mode === 'live'
          ? await api('/context-pack', 'POST', { query, budget, domain: graphFilter.domain || undefined })
          : await staticPack(query, budget, graphFilter.domain || '');
        renderPack();
      } catch (error) {
        notify(error.message);
      } finally {
        runBtn.disabled = false;
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === '[' && !event.ctrlKey && !event.metaKey && !event.altKey && window.innerWidth >= 900 &&
          !$('dialog').open && !event.target.closest('input, select, textarea, [contenteditable="true"]')) {
        event.preventDefault();
        setCompact(!preferences.compactSidebar);
        return;
      }
      if (event.key === 'Escape' && !$('graph-settings').hidden) {
        toggleGraphSettings(false);
        $('graph-settings-toggle').focus();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        const dialogEl = $('dialog');
        if (dialogEl.open) {
          if (dialogEl.querySelector('[data-palette="true"]')) {
            event.preventDefault();
            closeModal();
          }
          return;
        }
        event.preventDefault();
        openCommandPalette();
      } else if (event.key === 'Escape' && $('rail').dataset.open === 'true' && !$('dialog').open) {
        drawer(false, true);
      }
    });
    window.addEventListener('pagehide', () => { clearTimeout(settingsTimer); void flushSettings(true); });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 899 && $('rail').dataset.open === 'true') drawer(false);
    });
    function sendHeartbeat() {
      if (mode !== 'live' || document.visibilityState !== 'visible') return;
      void api('/api/ping', { method: 'POST', body: '{}' }).catch(() => null);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sendHeartbeat();
    });
    window.addEventListener('hashchange', () => {
      const targetBench = location.hash.replace(/^#/, '').split('&')[0];
      if (targetBench && targetBench !== active && workbenches.some(([b]) => b === targetBench)) {
        navigate(targetBench, false);
      }
    });
    bindGraph();
    const initialBench = location.hash.replace(/^#/, '').split('&')[0];
    navigate(workbenches.some(([b]) => b === initialBench) ? initialBench : 'constellation', false);
    void bootstrap().then(() => {
      if (mode === 'live') setInterval(sendHeartbeat, 45000);
    }).finally(() => $('boot-loader').classList.add('hidden'));
  }

  init();
})();



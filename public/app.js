(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const kinds = ['fact', 'gotcha', 'decision', 'preference', 'pattern', 'wisdom'];
  const tiers = ['open', 'gated', 'encrypted'];
  const modes = ['read-write', 'on-demand'];
  const fields = ['name', 'role', 'routine', 'focus', 'email', 'age', 'timezone', 'location', 'handles', 'languages', 'hardware'];
  const fieldLabels = {
    role: 'Role / Studies',
    routine: 'Daily Routine & Schedule',
    focus: 'Current Focus',
  };
  const harnesses = ['antigravity', 'codex', 'claude-code', 'opencode'];
  const adapters = ['obsidian', 'opencode', 'antigravity', 'claude-memory', 'codex', 'cursor', 'mcp-memory', 'native-jsonl'];
  const edgeKinds = ['supersedes', 'contradicts', 'relates_to', 'derived_from', 'blocks'];
  const workbenches = [
    ['constellation', 'Constellation', 'atlas'],
    ['slips', 'Slip Index', 'slips'],
    ['identity', 'Identity Card', 'identity'],
    ['vaults', 'Vaults & Leases', 'lock'],
    ['sessions', 'Sessions & Fork', 'fork'],
    ['hygiene', 'Hygiene & Bridge', 'health'],
  ];
  const paths = {
    atlas: 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4',
    slips: 'M5 5h14v15H5zM8 2h8M8 9h8m-8 4h8m-8 4h5',
    identity: 'M3 5h18v14H3zM13 9h5m-5 5h5M6 15c0-3 5-3 5 0m-1-5a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 1 1 2.8 0',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
    fork: 'M6 5v14M6 15c0-5 12 0 12-9M4 4h4v4H4zm12 0h4v4h-4zM4 17h4v4H4z',
    health: 'M3 12h4l3-7 4 14 3-7h4',
    add: 'M12 5v14M5 12h14',
    copy: 'M9 9h11v12H9zM15 5V3H4v12h2',
    download: 'M12 3v11m-4-4 4 4 4-4M5 15v5h14v-5',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19',
    moon: 'M20.9 13.4A8.9 8.9 0 0 1 10.6 3a9 9 0 1 0 10.3 10.4Z',
  };
  const fmt = new Intl.NumberFormat('en-US');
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

  function el(tag, attrs = {}, children = [], ns = null) {
    const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'className') node.setAttribute('class', value);
      else if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value);
      else if (name === 'text') node.textContent = value;
      else if (name === 'value' && !ns) node.value = value;
      else node.setAttribute(name, value === true ? '' : String(value));
    }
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

  function select(name, options, current, attrs = {}) {
    const node = el('select', { name, ...attrs }, options.map((item) => {
      const [value, label] = Array.isArray(item) ? item : [item, item];
      return el('option', { value, text: label });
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
    if (!isExchange && mode !== 'live') throw new Error('Open an authenticated Studio to use this operation.');
    const headers = { Accept: 'application/json' };
    if (sessionToken) headers.Authorization = 'Bearer ' + sessionToken;
    if (rawBody !== undefined || body !== undefined) headers['Content-Type'] = 'application/json';
    const targetPath = path.startsWith('/api/') ? path : '/api/v1' + path;
    const response = await fetch(targetPath, {
      method, headers, signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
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
      const snapshot = el('textarea', { className: 'clipboard-snapshot', value, readonly: true, 'aria-label': 'Text to copy' });
      const previous = document.activeElement;
      ($('dialog').open ? $('dialog-content') : document.body).append(snapshot);
      snapshot.select();
      const copied = document.execCommand('copy');
      snapshot.remove();
      previous?.focus();
      if (!copied) throw new Error('Clipboard access is unavailable.');
    }
    notify('Copied to clipboard.');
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
    const labels = { opening: 'Opening workspace', live: 'Local session', static: 'Static workspace', unavailable: 'Disconnected' };
    $('mode-label').textContent = labels[mode];
    $('mode-signal').dataset.mode = mode;
    $('release').textContent = 'v' + (state.version || '0.4.1');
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
    $('menu-button').setAttribute('aria-label', isOpen ? 'Close workbench navigation' : 'Open workbench navigation');
    if (isOpen) $('navigation').querySelector('[aria-current="page"]')?.focus();
    if (restore) $('menu-button').focus();
  }

  function buildNav() {
    $('navigation').replaceChildren(...workbenches.map(([id, label, symbol]) => el('button', {
      className: 'nav-button', type: 'button', 'data-bench': id, onclick: () => navigate(id, true),
    }, [icon(symbol, 16), label])));
  }

  function navigate(id, focus = false) {
    if (!workbenches.some(([bench]) => bench === id)) return;
    if (active === 'vaults' && id !== active) lockJournal(false);
    active = id;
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
    else if (active === 'hygiene') renderHygiene();
  }

  function toggleTheme() {
    const dark = document.documentElement.dataset.theme === 'light';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('theme-button').setAttribute('aria-pressed', String(dark));
    $('theme-button').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    $('theme-button').replaceChildren(icon(dark ? 'sun' : 'moon', 18));
    graphColors = null;
    requestGraph();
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
        const exchange = await api('/session/exchange', 'POST', { code });
        if (typeof exchange.token !== 'string' || !exchange.token) throw new Error('The launch code did not establish a session.');
        sessionToken = exchange.token;
        mode = 'live';
        await hydrate();
      } else {
        const isDataset = (data) => data && typeof data === 'object' && !Array.isArray(data);
        const exported = window.__SLIPDEX_STATIC_DATA__;
        const fallback = new URLSearchParams(location.search).get('demo') === '1' && window.__SLIPDEX_DEMO_FALLBACK__;
        const source = isDataset(exported) ? exported : fallback;
        if (!isDataset(source)) throw new Error('Open Studio from a fresh Slipdex launch link or load a static export.');
        state = structuredClone(source);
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
    } catch (error) {
      mode = 'unavailable';
      sessionToken = null;
      $('boot-status').hidden = false;
      $('boot-status').textContent = error.message;
    }
    modeChrome();
    renderBudget();
    renderPack();
    renderActive();
  }


  const packParts = [
    ['Shared Profile', 'meter-profile', 'sharedProfile'],
    ['Preferences', 'meter-preferences', 'preferences'],
    ['Gotchas', 'meter-gotchas', 'gotchas'],
    ['Decisions', 'meter-decisions', 'decisionsAndPatterns'],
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
    const headings = { preferences: 'Preferences', gotchas: 'Gotchas', decisionsAndPatterns: 'Decisions & patterns' };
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
      el('div', { className: 'pack-totals' }, [el('strong', { text: fmt.format(used) + ' / ' + fmt.format(limit) }), mono('tokens')]),
      meter(segments, used + ' of ' + limit + ' tokens'),
      el('ul', { className: 'pack-key' }, packParts.map(([label, type]) => el('li', {}, [
        el('i', { className: 'swatch ' + type, 'aria-hidden': 'true' }), label,
      ]))),
      ...(markdown ? [preview(markdown, 'Exact context-pack Markdown'), action('Copy Markdown', () => copy(markdown), { icon: 'copy' })] : []),
    );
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

  function renderAtlas() {
    const { nodes, edges } = graphData();
    const domains = unique(all(nodes).map(domainOf)).sort();
    $('atlas-stats').replaceChildren(...[[all(nodes).length, 'Slips'], [all(edges).length, 'Links'], [domains.length, 'Domains']].map(([value, label]) =>
      el('div', {}, [el('dt', { text: label }), el('dd', { text: fmt.format(value) })])));
    const focusDomain = graphFilter.domain;
    const featured = unique([...domains.slice(0, 4), focusDomain]);
    $('graph-filters').replaceChildren(
      ...[['', 'All domains'], ...featured.map((name) => [name, name])].map(([value, name]) => el('button', {
        type: 'button', className: 'chip', 'aria-pressed': String(focusDomain === value),
        onclick: (event) => {
          graphFilter.domain = value;
          updateGraphFilters();
          [...$('graph-filters').querySelectorAll('button')].find((item) => item.textContent === event.target.textContent)?.focus();
        },
      }, [name])),
      ...(domains.length > featured.length ? [select('graph-domain', [['', 'More domains'], ...domains.filter((name) => !featured.includes(name)).map((name) => [name, name])], '', {
        className: 'filter-select', 'aria-label': 'More graph domains', onchange: (event) => {
          graphFilter.domain = event.target.value;
          updateGraphFilters();
        },
      })] : []),
      select('graph-kind', [['', 'All kinds'], ...kinds], graphFilter.kind, {
        className: 'filter-select', 'aria-label': 'Graph kind', onchange: (event) => {
          graphFilter.kind = event.target.value;
          updateGraphFilters();
          $('graph-filters').querySelector('[name="graph-kind"]')?.focus();
        },
      }),
    );
    $('graph-note').textContent = [focusDomain, graphFilter.kind].filter(Boolean).join(' / ') || 'All domains';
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
      if (reduced.matches) return this.snap(this.target);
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
  const pinPositions = new Map();
  const camera = { scale: 1, x: 0, y: 0 };
  let zoomAnchor = null;
  let graphColors = null;
  let graphNodes = [];
  let graphLinks = [];
  let graphGroups = [];
  let tagLinks = [];
  let mini = null;
  let hover = null;
  let graphSelection = null;
  let dragging = null;
  let graphFrame = 0;
  let lastFrame = 0;
  let graphSteps = 0;

  function radius(node) {
    return clamp(4.2 + Math.sqrt(Number(node.hitCount ?? node.hit_count) || 0) * 0.9 + Number(Boolean(node.pinned)) * 2.6, 4.2, 12);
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

  function rebuildGraph() {
    if (!view.width) return;
    const { nodes, edges } = graphSlice();
    const backup = new Map(graphNodes.map((node) => [node.key, node]));
    const domains = new Map();
    const dominant = (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Number(b.hitCount || 0) - Number(a.hitCount || 0);
    nodes.forEach((node) => {
      const domain = domainOf(node);
      if (!domains.has(domain)) domains.set(domain, []);
      domains.get(domain).push(node);
    });
    const domainGroups = [...domains].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const count = domainGroups.length;
    if (!count) {
      graphGroups = [];
      graphNodes = [];
      graphLinks = [];
      tagLinks = [];
      hover = null;
      graphSelection = null;
      renderReadout();
      requestGraph();
      return;
    }

    const padX = view.width < 520 ? 18 : 28;
    const padTop = view.height < 380 ? 30 : 38;
    const padBottom = view.height < 380 ? 20 : 28;
    const minGap = view.width < 520 ? 18 : 28;
    const vGap = Math.max(minGap, 32);
    const availW = Math.max(160, view.width - padX * 2);
    const availH = Math.max(140, view.height - padTop - padBottom);

    const unscaled = domainGroups.map(([domain, members], index) => {
      const sorted = members.sort(dominant);
      const baseRx = clamp(34 + 15.5 * Math.sqrt(sorted.length), 46, 148);
      const baseRy = Math.round(baseRx * 0.85 * 10) / 10;
      return { domain, members: sorted, index, baseRx, baseRy };
    });

    const cols = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * (availW / availH) * 0.92))));
    const rows = Math.max(1, Math.ceil(count / cols));
    const buckets = Array.from({ length: rows }, () => ({ items: [], spanW: 0, maxRy: 0 }));
    for (const item of unscaled) {
      let best = buckets[0];
      for (const bucket of buckets) {
        if (bucket.items.length < cols && (best.items.length >= cols || bucket.spanW < best.spanW)) {
          best = bucket;
        }
      }
      if (best.items.length >= cols) {
        best = buckets.reduce((a, b) => (a.spanW <= b.spanW ? a : b));
      }
      best.spanW += (best.items.length ? minGap : 0) + item.baseRx * 2;
      best.maxRy = Math.max(best.maxRy, item.baseRy);
      best.items.push(item);
    }
    const activeBuckets = buckets.filter((b) => b.items.length > 0);
    const maxRowW = Math.max(...activeBuckets.map((b) => b.spanW), 1);
    const totalColH = activeBuckets.reduce((sum, b, idx) => sum + b.maxRy * 2 + (idx ? vGap : 0), 0);
    const totalBoxArea = unscaled.reduce((sum, g) => sum + (g.baseRx * 2 + minGap) * (g.baseRy * 2 + vGap), 0);

    const scaleW = availW / maxRowW;
    const scaleH = availH / Math.max(totalColH, 1);
    const scaleArea = Math.sqrt((availW * availH * 0.78) / Math.max(totalBoxArea, 1));
    const clusterScale = clamp(Math.min(1, scaleW, scaleH, scaleArea), 0.36, 1);
    const gapX = Math.max(view.width < 520 ? 14 : 26, Math.round(minGap * clusterScale));
    const gapY = Math.max(gapX + 4, Math.round(vGap * clusterScale));

    const totalScaledH = activeBuckets.reduce((sum, b, idx) => sum + b.maxRy * clusterScale * 2 + (idx ? gapY : 0), 0);
    let cursorY = padTop + Math.max(0, (availH - totalScaledH) / 2);

    graphGroups = [];
    activeBuckets.forEach((bucket, rowIdx) => {
      const rowRy = bucket.maxRy * clusterScale;
      const rowCenterY = cursorY + rowRy;
      const rowScaledW = bucket.items.reduce((sum, item, idx) => sum + item.baseRx * clusterScale * 2 + (idx ? gapX : 0), 0);
      let cursorX = padX + Math.max(0, (availW - rowScaledW) / 2);
      bucket.items.forEach((item, colIdx) => {
        const rx = Math.round(item.baseRx * clusterScale * 10) / 10;
        const ry = Math.round(item.baseRy * clusterScale * 10) / 10;
        const jitterY = activeBuckets.length > 1 ? ((colIdx + rowIdx) % 2 ? 4 : -4) * clusterScale : 0;
        const anchorX = cursorX + rx;
        const anchorY = rowCenterY + jitterY;
        cursorX += rx * 2 + gapX;
        graphGroups.push({
          domain: item.domain,
          members: item.members,
          index: item.index,
          rx,
          ry,
          x: anchorX,
          y: anchorY,
          anchorX,
          anchorY,
        });
      });
      cursorY += rowRy * 2 + gapY;
    });
    graphGroups.sort((a, b) => a.index - b.index);

    for (let iter = 0; iter < 25; iter++) {
      for (let i = 0; i < graphGroups.length; i++) {
        const a = graphGroups[i];
        const invA = 1 / Math.sqrt(Math.max(1, a.members.length));
        for (let j = i + 1; j < graphGroups.length; j++) {
          const b = graphGroups[j];
          const invB = 1 / Math.sqrt(Math.max(1, b.members.length));
          const sumRx = a.rx + b.rx + gapX;
          const sumRy = a.ry + b.ry + gapY;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let nd = Math.hypot(dx / sumRx, dy / sumRy);
          if (nd >= 1) continue;
          if (nd < 0.001) {
            const ang = i * 2.39996 + j * 0.7;
            dx = Math.cos(ang) * 0.01 * sumRx;
            dy = Math.sin(ang) * 0.01 * sumRy;
            nd = Math.hypot(dx / sumRx, dy / sumRy);
          }
          const factor = (1 / nd - 1) * 0.72;
          const pushX = dx * factor;
          const pushY = dy * factor;
          const weightSum = invA + invB;
          a.x -= pushX * (invA / weightSum);
          a.y -= pushY * (invA / weightSum);
          b.x += pushX * (invB / weightSum);
          b.y += pushY * (invB / weightSum);
        }
      }
      for (const g of graphGroups) {
        if (iter < 16) {
          g.x += (g.anchorX - g.x) * 0.04;
          g.y += (g.anchorY - g.y) * 0.04;
        }
        const toolsW = view.width < 520 ? 54 : 50;
        const toolsH = view.width < 520 ? 152 : 126;
        if (g.x + g.rx > view.width - toolsW && g.y - g.ry - 22 < toolsH) {
          const leftRoom = (g.x - g.rx) - padX;
          if (leftRoom > 8) g.x -= Math.min(leftRoom, (g.x + g.rx) - (view.width - toolsW)) * 0.45;
          else g.y += (toolsH - (g.y - g.ry - 22)) * 0.35;
        }
        const minX = padX + g.rx;
        const maxX = Math.max(minX, view.width - padX - g.rx);
        const minY = padTop + g.ry;
        const maxY = Math.max(minY, view.height - padBottom - g.ry);
        g.x = clamp(g.x, minX, maxX);
        g.y = clamp(g.y, minY, maxY);
      }
    }

    graphNodes = graphGroups.flatMap((group) => group.members.map((slip, index) => {
      const key = keyOf(slip);
      const len = group.members.length;
      const angle = len === 2 ? index * Math.PI + 0.35 : index * 2.39996 + group.index * 1.2;
      const orbit = len === 1 ? 0 : len === 2 ? 0.36 : (index === 0 ? 0 : 0.22 + 0.52 * Math.sqrt(index / len));
      const tx = group.x + Math.cos(angle) * group.rx * orbit;
      const ty = group.y + Math.sin(angle) * group.ry * orbit;
      const fixed = pinPositions.get(key);
      const old = backup.get(key);
      const retain = old && Math.hypot(tx - old.tx, ty - old.ty) < 12;
      return { key, slip, group, tx, ty, x: fixed?.x ?? (retain ? old.x : tx), y: fixed?.y ?? (retain ? old.y : ty),
        vx: 0, vy: 0, r: radius(slip), fixed: Boolean(fixed), rank: index };
    }));
    const graphByKey = new Map(graphNodes.map((node) => [node.key, node]));
    graphLinks = edges.map((edge) => ({ edge, from: graphByKey.get(edge.fromKey), to: graphByKey.get(edge.toKey) }));
    const tagGroups = new Map();
    graphNodes.forEach((node) => tagsOf(node.slip.tags).forEach((tag) => {
      if (!tagGroups.has(tag)) tagGroups.set(tag, []);
      const group = tagGroups.get(tag);
      if (group.length < 12) group.push(node);
    }));
    const pairs = new Set(graphLinks.map(({ from, to }) => [from.key, to.key].sort().join('|')));
    tagLinks = [];
    tagGroups.forEach((group) => {
      for (let i = 1; i < group.length && tagLinks.length < 180; i++) {
        const a = group[i - 1];
        const b = group[i];
        const key = [a.key, b.key].sort().join('|');
        if (!pairs.has(key)) {
          tagLinks.push([a, b]);
          pairs.add(key);
        }
      }
    });
    graphSteps = graphNodes.length > 200 ? 18 : 65;
    for (let i = 0; i < (reduced.matches ? graphSteps : 18); i++) integrateGraph();
    if (reduced.matches) graphSteps = 0;
    hover = null;
    if (graphSelection && !graphByKey.has(graphSelection.key)) graphSelection = null;
    else if (graphSelection) graphSelection = graphByKey.get(graphSelection.key);
    renderReadout();
    requestGraph();
  }

  function integrateGraph() {
    const grid = new Map();
    const cell = 36;
    for (const node of graphNodes) {
      node.vx += (node.tx - node.x) * 0.026;
      node.vy += (node.ty - node.y) * 0.026;
      const gx = Math.floor(node.x / cell);
      const gy = Math.floor(node.y / cell);
      for (let x = gx - 1; x <= gx + 1; x++) {
        for (let y = gy - 1; y <= gy + 1; y++) {
          for (const other of grid.get(x + ':' + y) || []) {
            if (node.group !== other.group) continue;
            const dx = node.x - other.x || 0.01;
            const dy = node.y - other.y || 0.01;
            const distance = Math.hypot(dx, dy);
            const densePad = node.group.members.length > 24 ? 8 : 13;
            const overlap = Math.min(cell, node.r + other.r + densePad) - distance;
            if (overlap <= 0) continue;
            const force = overlap * 0.11 / distance;
            node.vx += dx * force;
            node.vy += dy * force;
            other.vx -= dx * force;
            other.vy -= dy * force;
          }
        }
      }
      const key = gx + ':' + gy;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(node);
    }
    for (const { from, to } of graphLinks) {
      if (from.group !== to.group) continue;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const distance = Math.hypot(dx, dy);
      const ideal = Math.min(48, from.group.rx * 0.62);
      const force = clamp((distance - ideal) * 0.005, -0.14, 0.24);
      from.vx += dx * force / Math.max(distance, 1);
      from.vy += dy * force / Math.max(distance, 1);
      to.vx -= dx * force / Math.max(distance, 1);
      to.vy -= dy * force / Math.max(distance, 1);
    }
    for (const node of graphNodes) {
      if (node.fixed) continue;
      node.x += node.vx *= 0.68;
      node.y += node.vy *= 0.68;
      const maxRx = Math.max(node.r + 1, node.group.rx * 0.84);
      const maxRy = Math.max(node.r + 1, node.group.ry * 0.84);
      const dx = node.x - node.group.x;
      const dy = node.y - node.group.y;
      const norm = Math.hypot(dx / maxRx, dy / maxRy);
      if (norm > 0.82) {
        const pull = (norm - 0.82) * 0.22;
        node.vx -= (dx / norm) * pull;
        node.vy -= (dy / norm) * pull;
      }
      if (norm > 1) {
        node.x = node.group.x + dx / norm;
        node.y = node.group.y + dy / norm;
        node.vx *= 0.3;
        node.vy *= 0.3;
      }
    }
  }

  function requestGraph() {
    if (!ctx || active !== 'constellation' || document.hidden || graphFrame) return;
    graphFrame = requestAnimationFrame(drawGraph);
  }

  function colorSet() {
    const computed = getComputedStyle(document.documentElement);
    return Object.fromEntries(['ink', 'secondary', 'muted', 'green', 'gold', 'accent', 'blue', 'violet', 'line', 'paper', 'rail'].map((key) =>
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

  function roundBox(x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  }

  function clipLabel(value, maxChars) {
    const str = String(value ?? '').trim();
    return str.length <= maxChars ? str : str.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '\u2026';
  }

  function drawEdge(link, stateMode) {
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

    const spotlight = stateMode === 'spotlight';
    const dimmed = stateMode === 'dim';
    const color = kind === 'contradicts'
      ? graphColors.gold
      : kind === 'supersedes'
        ? graphColors.accent
        : kind === 'blocks' && spotlight
          ? graphColors.violet
          : spotlight
            ? graphColors.blue
            : graphColors.muted;
    const alpha = spotlight ? 0.90 : dimmed ? 0.03 : (intra ? 0.22 : 0.085);
    const lineWidth = spotlight ? 1.75 : dimmed ? 0.75 : (intra ? 1.0 : 0.85);
    const arrowSize = spotlight ? 6 : dimmed ? 3 : (intra ? 4.2 : 3.5);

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
    ctx.moveTo(endX, endY);
    ctx.lineTo(endX - arrowSize * Math.cos(angle - 0.49), endY - arrowSize * Math.sin(angle - 0.49));
    ctx.lineTo(endX - arrowSize * Math.cos(angle + 0.49), endY - arrowSize * Math.sin(angle + 0.49));
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function groupColor(index) {
    return graphColors[['accent', 'green', 'blue', 'gold', 'violet'][index % 5]];
  }

  function drawGraph(time) {
    graphFrame = 0;
    if (!view.width || active !== 'constellation') {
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
    camera.scale = scale;
    camera.x = pan.x + view.width * (1 - scale) / 2;
    camera.y = pan.y + view.height * (1 - scale) / 2;
    if (graphSteps > 0) {
      integrateGraph();
      graphSteps--;
    }
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    graphColors ||= colorSet();
    if (!graphNodes.length) {
      ctx.fillStyle = graphColors.secondary;
      ctx.font = '500 14px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(mode === 'opening' ? 'Opening lineage map' : 'No slips in this view', view.width / 2, view.height / 2);
      ctx.textAlign = 'left';
    } else {
      drawMapContents();
      drawMinimap();
    }
    $('zoom-level').textContent = Math.round(scale * 100) + '%';
    if (graphSteps > 0 || zoom.value !== zoom.target) requestGraph();
    else lastFrame = 0;
  }

  function drawMapContents() {
    const current = hover || graphSelection;
    const neighbors = new Set(current ? [current.key] : []);
    const activeGroups = new Set();
    if (current) {
      activeGroups.add(current.group);
      for (const link of graphLinks) {
        if (link.from.key === current.key) {
          neighbors.add(link.to.key);
          activeGroups.add(link.to.group);
        } else if (link.to.key === current.key) {
          neighbors.add(link.from.key);
          activeGroups.add(link.from.group);
        }
      }
    }
    const packed = packedKeys();
    const idsInView = new Map();
    for (const node of graphNodes) idsInView.set(String(node.slip.id), (idsInView.get(String(node.slip.id)) || 0) + 1);

    const u = 1 / camera.scale;
    const headerScale = clamp(1 / Math.pow(camera.scale, 0.55), 0.45, 1.15);
    const occupied = [];
    const overlapsBox = (box, list, pad = 3 * u) => list.some((other) =>
      box.x - pad < other.x + other.w &&
      box.x + box.w + pad > other.x &&
      box.y - pad < other.y + other.h &&
      box.y + box.h + pad > other.y
    );

    ctx.save();
    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.scale, camera.scale);

    for (const group of graphGroups) {
      const color = groupColor(group.index);
      const groupOn = !current || activeGroups.has(group);
      ellipse(group.x, group.y, group.rx, group.ry, color, null, groupOn ? 0.042 : 0.012);
      ctx.setLineDash([3, 5]);
      ellipse(group.x, group.y, group.rx, group.ry, null, color, groupOn ? 0.28 : 0.22 * 0.45);
      ctx.setLineDash([]);

      const pillText = group.domain + ' \u00b7 ' + group.members.length;
      ctx.font = '600 ' + (10 * headerScale) + 'px "JetBrains Mono", monospace';
      const pillW = Math.ceil(ctx.measureText(pillText).width + 14 * headerScale);
      const pillH = 18 * headerScale;
      const pillCenterY = group.y - group.ry - 11 * headerScale;
      const pillX = group.x - pillW / 2;
      const pillY = pillCenterY - pillH / 2;
      occupied.push({ x: pillX, y: pillY, w: pillW, h: pillH });

      ctx.globalAlpha = groupOn ? 0.92 : 0.22;
      ctx.fillStyle = graphColors.paper;
      roundBox(pillX, pillY, pillW, pillH, 9 * headerScale);
      ctx.fill();
      ctx.globalAlpha = groupOn ? 0.35 : 0.14;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1 * headerScale;
      ctx.stroke();
      ctx.globalAlpha = groupOn ? 0.95 : 0.22;
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, group.x, pillCenterY + 0.5 * headerScale);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1;

    if (current) {
      ctx.save();
      ctx.strokeStyle = graphColors.muted;
      ctx.lineWidth = 0.75 * u;
      ctx.setLineDash([2 * u, 4 * u]);
      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      for (const [a, b] of tagLinks) {
        if (a.key === current.key || b.key === current.key) {
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    const spotlightLinks = [];
    for (const link of graphLinks) {
      if (!current) {
        drawEdge(link, 'resting');
      } else if (link.from.key === current.key || link.to.key === current.key) {
        spotlightLinks.push(link);
      } else {
        drawEdge(link, 'dim');
      }
    }
    for (const link of spotlightLinks) {
      drawEdge(link, 'spotlight');
    }

    for (const node of graphNodes) {
      const isNeighbor = current ? neighbors.has(node.key) : false;
      const on = !current || isNeighbor;
      const id = String(node.slip.id);
      const selected = packed.has(node.key) || (idsInView.get(id) === 1 && packed.has(id));
      const locked = flag(node.slip, 'humanVerified', 'human_verified') || flag(node.slip, 'legacyLocked', 'legacy_locked');
      const color = groupColor(node.group.index);
      if (selected) {
        ctx.shadowBlur = on ? 12 : 0;
        ctx.shadowColor = graphColors.gold;
        ellipse(node.x, node.y, node.r + 7.5, node.r + 7.5, null, graphColors.gold, on ? 0.88 : 0.22, 1.3);
        ctx.shadowBlur = 0;
        ellipse(node.x, node.y, node.r + 5, node.r + 5, null, graphColors.green, on ? 0.88 : 0.22, 1);
      }
      if (current && isNeighbor) {
        ellipse(node.x, node.y, node.r + (current === node ? 5 : 3.5), node.r + (current === node ? 5 : 3.5),
          color, null, current === node ? 0.16 : 0.10);
        ellipse(node.x, node.y, node.r + (current === node ? 3.6 : 2.6), node.r + (current === node ? 3.6 : 2.6),
          null, color, current === node ? 0.94 : 0.58, current === node ? 1.45 : 1.1);
      }
      if (locked) {
        ellipse(node.x, node.y, node.r + 3, node.r + 3, null, graphColors.green, on ? 0.82 : 0.22);
        ellipse(node.x, node.y, node.r + 5, node.r + 5, null, graphColors.green, on ? 0.58 : 0.14);
      }
      ellipse(node.x, node.y, node.r, node.r, color, graphColors.paper, current ? (isNeighbor ? 0.98 : 0.22) : 0.94, 1.2);
    }

    const drawNodePill = (x, y, w, h, radiusPx, label, borderColor, primary) => {
      ctx.globalAlpha = primary ? 0.96 : 0.90;
      ctx.fillStyle = graphColors.paper;
      roundBox(x, y, w, h, radiusPx);
      ctx.fill();
      ctx.globalAlpha = primary ? 0.85 : 0.42;
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = (primary ? 1.25 : 1) * u;
      ctx.stroke();
      ctx.globalAlpha = primary ? 1 : 0.92;
      ctx.fillStyle = primary ? graphColors.ink : graphColors.secondary;
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + (primary ? 8 : 6) * u, y + h / 2 + 0.5 * u);
      ctx.textBaseline = 'alphabetic';
      ctx.globalAlpha = 1;
    };

    if (current) {
      const worldLeft = -camera.x / camera.scale + 8 * u;
      const worldRight = (view.width - camera.x) / camera.scale - 8 * u;
      const worldTop = -camera.y / camera.scale + 8 * u;
      const worldBottom = (view.height - camera.y) / camera.scale - 8 * u;

      const curLabel = clipLabel(titleOf(current.slip), 46);
      ctx.font = '700 ' + (11 * u) + 'px "Plus Jakarta Sans", sans-serif';
      const curW = Math.ceil(ctx.measureText(curLabel).width + 16 * u);
      const curH = 22 * u;
      let curX = current.x + current.r + 8 * u;
      if (curX + curW > worldRight) {
        curX = Math.max(worldLeft, current.x - current.r - 8 * u - curW);
      }
      const curY = clamp(current.y - curH / 2, worldTop, Math.max(worldTop, worldBottom - curH));
      const curBox = { x: curX, y: curY, w: curW, h: curH };
      occupied.push(curBox);
      occupied.push({ x: current.x - current.r - 2 * u, y: current.y - current.r - 2 * u, w: (current.r + 2 * u) * 2, h: (current.r + 2 * u) * 2 });
      drawNodePill(curX, curY, curW, curH, 5 * u, curLabel, groupColor(current.group.index), true);

      const neighborNodes = graphNodes
        .filter((n) => n !== current && neighbors.has(n.key))
        .sort((a, b) => Number(b.group !== current.group) - Number(a.group !== current.group) || b.r - a.r);

      let shown = 0;
      ctx.font = '600 ' + (10 * u) + 'px "Plus Jakarta Sans", sans-serif';
      for (const nb of neighborNodes) {
        if (shown >= 4) break;
        const nbLabel = clipLabel(titleOf(nb.slip), 26);
        const nbW = Math.ceil(ctx.measureText(nbLabel).width + 12 * u);
        const nbH = 18 * u;
        const candidates = [
          { x: nb.x + nb.r + 6 * u, y: nb.y - nbH / 2 },
          { x: nb.x - nb.r - 6 * u - nbW, y: nb.y - nbH / 2 },
          { x: nb.x - nbW / 2, y: nb.y + nb.r + 5 * u },
          { x: nb.x - nbW / 2, y: nb.y - nb.r - 5 * u - nbH },
        ];
        const placed = candidates
          .map((pos) => ({
            x: clamp(pos.x, worldLeft, Math.max(worldLeft, worldRight - nbW)),
            y: clamp(pos.y, worldTop, Math.max(worldTop, worldBottom - nbH)),
            w: nbW,
            h: nbH,
          }))
          .find((box) => !overlapsBox(box, occupied, 3 * u));
        if (!placed) continue;
        occupied.push(placed);
        drawNodePill(placed.x, placed.y, placed.w, placed.h, 4 * u, nbLabel, groupColor(nb.group.index), false);
        shown++;
      }
    } else if (camera.scale < 1.42) {
      const anchors = graphNodes.filter((node) => node.rank === 0 && node.group.rx >= 92 && node.group.members.length >= 4);
      ctx.font = '600 ' + (9.5 * u) + 'px "Plus Jakarta Sans", sans-serif';
      for (const node of anchors) {
        const label = clipLabel(titleOf(node.slip), 20);
        const w = Math.ceil(ctx.measureText(label).width + 12 * u);
        const h = 16 * u;
        if (w > node.group.rx * 1.56) continue;
        const minX = node.group.x - node.group.rx * 0.78;
        const maxX = node.group.x + node.group.rx * 0.78 - w;
        const x = clamp(node.x - w / 2, minX, Math.max(minX, maxX));
        const y = node.y + node.r + 4 * u;
        const box = { x, y, w, h };
        if (overlapsBox(box, occupied, 4 * u)) continue;
        occupied.push(box);
        drawNodePill(x, y, w, h, 4 * u, label, graphColors.line, false);
      }
    } else {
      const dotBoxes = graphNodes.map((n) => ({ x: n.x - n.r, y: n.y - n.r, w: n.r * 2, h: n.r * 2 }));
      const maxChars = camera.scale >= 2.2 ? 34 : 24;
      const sortedNodes = [...graphNodes].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || a.rank - b.rank);
      ctx.font = '600 ' + (10 * u) + 'px "Plus Jakarta Sans", sans-serif';
      for (const node of sortedNodes) {
        const label = clipLabel(titleOf(node.slip), maxChars);
        const w = Math.ceil(ctx.measureText(label).width + 12 * u);
        const h = 18 * u;
        const candidates = [
          { x: node.x + node.r + 6 * u, y: node.y - h / 2, w, h },
          { x: node.x - node.r - 6 * u - w, y: node.y - h / 2, w, h },
        ];
        const placed = candidates.find((box) => !overlapsBox(box, occupied, 3 * u) && !overlapsBox(box, dotBoxes, 1 * u));
        if (!placed) continue;
        occupied.push(placed);
        drawNodePill(placed.x, placed.y, placed.w, placed.h, 4 * u, label, groupColor(node.group.index), false);
      }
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
    const fit = Math.min((width - 12) / view.width, (height - 11) / view.height);
    const ox = x + (width - view.width * fit) / 2;
    const oy = y + (height - view.height * fit) / 2;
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

  function renderReadout() {
    const node = hover || graphSelection;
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
      ...(graphSelection === node ? [action('Open slip', () => showSlip(slip))] : []),
    );
  }

  function zoomAt(factor, at = { x: view.width / 2, y: view.height / 2 }) {
    const start = world(at);
    zoomAnchor = { ...at, worldX: start.x, worldY: start.y };
    zoom.target = clamp(zoom.target * factor, 0.52, 4.5);
    requestGraph();
  }

  function fitGraph() {
    pan.x = pan.y = 0;
    zoom.snap(1);
    zoomAnchor = null;
    requestGraph();
  }

  function bindGraph() {
    if (!ctx) return;
    new ResizeObserver(resizeGraph).observe(canvas);
    document.addEventListener('visibilitychange', requestGraph);
    document.fonts?.ready.then(requestGraph);
    $('zoom-in').addEventListener('click', () => zoomAt(1.25));
    $('zoom-out').addEventListener('click', () => zoomAt(0.8));
    $('zoom-reset').addEventListener('click', fitGraph);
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
      dragging = { id: event.pointerId, p, node: nodeAt(p), x: pan.x, y: pan.y, moved: false };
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
          pinPositions.set(dragging.node.key, position);
        } else {
          pan.x = dragging.x + dx;
          pan.y = dragging.y + dy;
        }
        requestGraph();
        return;
      }
      const next = nodeAt(p);
      if (next === hover) return;
      hover = next;
      canvas.dataset.hover = String(Boolean(hover));
      renderReadout();
      requestGraph();
    });
    const endPan = (event) => {
      if (dragging?.id !== event.pointerId) return;
      if (!dragging.moved && event.type === 'pointerup') graphSelection = dragging.node;
      dragging = null;
      delete canvas.dataset.dragging;
      renderReadout();
      requestGraph();
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, endPan);
    canvas.addEventListener('pointerleave', () => {
      hover = null;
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
      return { ...edge, fromVault, toVault, fromId: edge.fromId ?? from, toId: edge.toId ?? to,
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
    return value == null || Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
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
      heading('slips', 'ARCHIVE', 'Slip Index', 'Browse slips, inspect revision history, and review suggested edits.',
        button('New slip', () => slipDialog(), { className: 'primary', icon: 'add', disabled: !canWrite })),
      el('div', { className: 'split index-split' }, [
        el('div', { className: 'stack' }, [
          panel('Index filters', [el('div', { className: 'filter-grid' }, [
            field('Search slips', input('q', slipFilters.q, { id: 'slip-search', type: 'search', placeholder: 'Search titles, text, and tags',
              oninput: (event) => changeSlipFilter('q', event.target.value, true) }), true),
            filter('vault', 'Vault', vaultNames()),
            filter('state', 'State', ['active', 'superseded', 'archived']),
            filter('kind', 'Kind', [['', 'All kinds'], ...kinds]),
            filter('domain', 'Domain', [['', 'All domains'], ...domains]),
            field('Tag', input('tag', slipFilters.tag, {
              list: 'slip-tags', placeholder: 'Any tag', onchange: (event) => changeSlipFilter('tag', clean(event.target.value)),
            }), true),
            el('datalist', { id: 'slip-tags' }, tags.map((tag) => el('option', { value: tag }))),
          ])], 'slips'),
          el('section', { className: 'panel' }, [
            el('header', { className: 'panel-heading' }, [el('h2', { text: 'Slips' }), el('span', { id: 'slip-count', className: 'technical', role: 'status' })]),
            el('div', { id: 'slip-list', className: 'index-list' }),
          ]),
          panel('Proposal inbox', [
            ...(pending(state.proposals).length ? pending(state.proposals).map((proposal) => {
              const slip = proposalSlip(proposal);
              return button((proposal.candidate?.title || slip.title || 'Slip #' + slip.id) + ' / ' + slip.vault,
                () => proposal.create ? reviewNewProposal(proposal) : showSlip(slip).catch((error) => notify(error.message)));
            }) : [empty('No pending proposals.')]),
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
      el('div', { className: 'badges' }, [badge(slip.kind), badge(domainOf(slip)),
        flag(slip, 'humanVerified', 'human_verified') && badge('Verified', 'good'),
        slip.pinned && badge('Pinned', 'accent')]),
    ])) : [empty('No slips match these filters.')]));
    if (slipCursor != null) {
      target.append(el('div', { className: 'panel-body' }, action('Load more slips', () => loadIndex(true))));
    }
  }

  function staticDetail(slip) {
    const key = keyOf(slip);
    const existing = state.detailsByKey[key];
    if (existing) return existing;
    const item = staticSlips().find((candidate) => keyOf(candidate) === key);
    if (!item) throw new Error('This slip is unavailable in the static workspace.');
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
    return [harness, session, turn != null ? 'turn #' + turn : ''].filter(Boolean).join(' / ');
  }

  function inspectorText(item) {
    const value = revisionContent(item);
    return [value.text || '', value.fix ? 'Fix\n' + value.fix : '',
      value.rationale ? 'Rationale\n' + value.rationale : '',
      value.alternatives ? 'Alternatives\n' + value.alternatives : ''].filter(Boolean).join('\n\n');
  }

  function renderInspector(moveFocus = false) {
    const target = $('slip-inspector');
    if (!target) return;
    if (!slipDetails) {
      target.replaceChildren(panel('Inspector', [empty(selectedSlip ? 'Opening slip…' : 'Select a slip to inspect its history.')], 'slips'));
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
    const revCounterNode = mono('rev ' + revision + ' / ' + head);
    const titleNode = el('h3', { id: 'inspected-title', tabindex: '-1', text: titleOf(value) });
    const badgesNode = el('div', { className: 'badges' });
    const originHost = el('div', {});
    const previewNode = preview(inspectorText(value), 'Revision text');
    const actionsNode = el('div', { className: 'actions' });
    let verifiedInput = null;
    const verifiedSwitch = check('verified', 'Human verified', flag(value, 'humanVerified', 'human_verified'), {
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
      revCounterNode.textContent = 'rev ' + revision + ' / ' + head;
      slider.setAttribute('aria-valuetext', 'Revision ' + revision + ' of ' + head);
      titleNode.textContent = titleOf(curVal);
      badgesNode.replaceChildren(
        badge(curVal.kind || slip.kind),
        badge(domainOf(curVal)),
        ...distinctTags(curVal).map((tag) => badge(tag)),
      );
      originHost.replaceChildren(originLabel(curVal) ? mono(originLabel(curVal)) : empty('No provenance recorded.'));
      previewNode.textContent = inspectorText(curVal);
      actionsNode.replaceChildren(
        ...(isHead ? [
          button('Edit slip', () => slipDialog(slip), { className: 'primary' }),
          button('Add link', () => linkDialog(slip)),
          ...(statusOf(slip) === 'active' ? [button('Archive', () => confirmArchive(slip))] : []),
        ] : [action('Restore rev ' + revision + ' as rev ' + (head + 1), () => changeSlip(slip, 'undo', { toRev: revision, ifRev: head }), { className: 'primary' })]),
      );
      if (verifiedInput) {
        verifiedInput.checked = flag(curVal, 'humanVerified', 'human_verified');
        verifiedInput.disabled = !isHead;
      }
    }

    const slider = el('input', { type: 'range', min: 0, max: available.length - 1, step: 1,
      value: Math.max(0, available.indexOf(revision)), id: 'revision-slider', disabled: available.length <= 1,
      'aria-valuetext': 'Revision ' + revision + ' of ' + head });
    slider.addEventListener('input', () => {
      revision = available[Number(slider.value)];
      syncRevisionView();
    });
    syncRevisionView();
    const filteredProposals = pending([...all(proposals), ...pending(state.proposals).filter((item) => keyOf(proposalSlip(item)) === keyOf(slip))]);
    const distinct = [...new Map(filteredProposals.map((item) => [proposalId(item), item])).values()];
    target.replaceChildren(panel('Inspector', [
      el('header', {}, [mono(vaultOf(slip) + ' #' + slip.id + ' / ' + statusOf(slip)),
        titleNode,
        badgesNode,
      ]),
      el('div', { className: 'budget-control' }, [
        el('label', { for: 'revision-slider', text: 'Revision history' }),
        revCounterNode, slider,
        el('div', { className: 'range-ends technical' }, [el('span', { text: 'rev ' + available[0] }), el('span', { text: 'rev ' + head })]),
      ]),
      originHost,
      previewNode,
      actionsNode,
      verifiedSwitch,
      ...(all(edges).length ? [el('details', {}, [
        el('summary', { text: 'Lineage links (' + edges.length + ')' }),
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
    ] : [empty('No revision recorded.')]]);
  }

  function proposalDiff(proposal, base, head) {
    const candidate = proposal.candidate ?? proposal.patch ?? proposal.proposed ?? {};
    const baseline = base || (proposal.create ? null : head);
    const proposed = { ...revisionContent(baseline), ...(candidate.body || {}), ...candidate };
    const stale = !proposal.create && (Number(proposal.baseRev) !== revOf(head) || Boolean(proposal.stale));
    const defEdges = all(proposal.deferredEdges);
    return el('section', { className: 'stack proposal' }, [
      el('header', {}, [el('h3', { text: 'Agent proposal' }),
        mono([originLabel(proposal), stale ? 'Head changed since the proposal' : 'Base rev ' + (proposal.baseRev ?? 0)].filter(Boolean).join(' / '))]),
      el('div', { className: 'three-way' }, [
        diffColumn('Base', base, proposed, 'diff-remove'),
        diffColumn('Current Head', head, base, 'diff-add'),
        diffColumn('Agent Proposal', proposed, baseline, 'diff-add'),
      ]),
      ...(defEdges.length ? [el('div', { className: 'stack' }, [
        el('h4', { text: 'Deferred links on approval (' + defEdges.length + ')' }),
        el('ul', { className: 'report-list' }, defEdges.map((edge) =>
          el('li', {}, [mono('#' + edge.fromId + ' -> #' + edge.toId + ' (' + (edge.edgeKind || 'relates_to') + (edge.label ? ': ' + edge.label : '') + (edge.requiresCompanionApproval ? ', waits for companion approval' : '') + ')')]))),
      ])] : []),
      el('div', { className: 'actions' }, [
        action('Approve', () => decideProposal(proposal, 'accepted'), { className: 'primary', disabled: stale }),
        action('Reject', () => decideProposal(proposal, 'rejected')),
      ]),
    ]);
  }

  function reviewNewProposal(proposal) {
    modal('Review new slip', proposalDiff(proposal, null, null));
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
    if (state.offTheRecord) throw new Error('Turn off the off-the-record latch to change stored memory.');
    if (mode !== 'live' && mode !== 'static') throw new Error('Open a workspace to make changes.');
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
    if (revOf(head) !== payload.ifRev) throw new Error('The slip head changed. Reopen the inspector and review the current revision.');
    const nextRev = revOf(head) + 1;
    const source = operation === 'undo' ? all(detail.revisions).find((item) => Number(item.rev) === payload.toRev) : payload;
    if (!source) throw new Error('The requested revision is unavailable.');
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
    notify(result.action === 'proposed' ? 'Proposal queued for review.' : 'Slip ' + result.action + '.');
    return result;
  }

  function confirmArchive(slip) {
    modal('Archive slip', el('div', { className: 'stack' }, [
      text(titleOf(slip)),
      action('Archive slip', async () => {
        await changeSlip(slip, 'archive', { ifRev: revOf(slip) });
        closeModal();
      }, { className: 'danger-button' }),
    ]));
  }

  function slipDialog(slip) {
    const editing = Boolean(slip);
    const current = slip || {};
    modal(editing ? 'Edit slip' : 'New slip', form([
      ...(editing ? [el('p', { className: 'technical span-all', text: vaultOf(slip) + ' #' + slip.id + ' / --if-rev ' + revOf(slip) })] : []),
      field('Title', input('title', current.title, { maxlength: 96, required: editing, autofocus: true }), true),
      field('Text', area('text', current.text, { required: true, minlength: 3, maxlength: 8000, rows: 5 }), true),
      ...(!editing ? [field('Vault', select('vault', vaultNames(), slipFilters.vault))] : []),
      field('Kind', select('kind', kinds, current.kind || 'fact')),
      field('Domain', input('domain', current.domain || 'general', { maxlength: 96, required: true })),
      field('Tags', input('tags', tagsOf(current.tags).join(', '), { placeholder: 'Comma-separated tags' })),
      field('Actor', select('actor', [['human', 'Human'], ['agent', 'Agent (simulate)']], 'human')),
      field('Fix', area('fix', current.fix, { maxlength: 8000 }), true),
      field('Rationale', area('rationale', current.rationale, { maxlength: 8000 }), true),
      check('humanVerified', 'Human verified', flag(current, 'humanVerified', 'human_verified')),
      check('pinned', 'Pinned', Boolean(current.pinned)),
    ], async (data) => {
      requireWrite();
      const payload = {
        title: clean(data.get('title')), text: clean(data.get('text')), kind: data.get('kind'), domain: clean(data.get('domain')),
        tags: tagsOf(data.get('tags')), fix: clean(data.get('fix')), rationale: clean(data.get('rationale')), actor: data.get('actor'),
        pinned: data.has('pinned'),
      };
      if (payload.text.length < 3) throw new Error('Enter at least three characters of slip text.');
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
        notify(result.proposal ? 'Proposal queued for review.' : result.candidate ? 'Identity candidate queued.' : 'Slip saved.');
      }
      closeModal();
    }, editing ? 'Save revision' : 'Create slip'));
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
        throw new Error('This proposal has already been decided.');
      }
      if (outcome === 'accepted') {
        const draft = revisionContent(proposal.candidate);
        if (proposal.create) staticStoreSlip({ ...draft, humanVerified: false });
        else {
          const detail = staticDetail(ref);
          const head = detail.slip;
          if (Number(proposal.baseRev) !== revOf(head)) throw new Error('The head changed after this proposal was written.');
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
    notify('Proposal ' + outcome + '.');
  }

  function linkDialog(source) {
    const choices = all(graphData().nodes).filter((target) => vaultOf(target) === vaultOf(source) && String(target.id) !== String(source.id));
    modal('Add lineage link', choices.length ? form([
      field('Target slip', select('to', choices.map((item) => [String(item.id), titleOf(item)]), String(choices[0].id)), true),
      field('Relationship', select('kind', edgeKinds, 'relates_to')),
      field('Label', input('label', '', { maxlength: 160 })),
    ], async (data) => {
      requireWrite();
      await saveEdge({ vault: vaultOf(source), fromId: Number(source.id), toId: Number(data.get('to')), edgeKind: data.get('kind'), label: clean(data.get('label')) });
      await refreshInspector(source);
      closeModal();
      notify('Lineage link added.');
    }, 'Add link') : empty('This vault has no other slips to link.'));
  }

  async function saveEdge(payload) {
    if (mode === 'live') await api('/edges', 'POST', payload);
    else {
      const edge = { ...payload, edgeId: localUuid('edge-') };
      const graph = graphData();
      if (all(graph.edges).some((item) => item.vault === edge.vault && Number(item.fromId) === edge.fromId &&
          Number(item.toId) === edge.toId && item.edgeKind === edge.edgeKind)) {
        throw new Error('This lineage link already exists.');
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
      heading('identity', 'PROFILE', 'Identity Card', 'Choose which identity fields appear in the agent context pack.'),
      el('div', { className: 'split' }, [
        panel('Profile card', [
          check('card', 'Card enabled', Boolean(profile.cardEnabled), { switch: true, change: (event) => applySwitch(event,
            () => updateProfile('/profile/card', 'PATCH', { enabled: event.target.checked }, () => { profile.cardEnabled = event.target.checked; })) }),
          ...(profile.encryptedLocked ? [empty('Private fields are locked. Use your profile passphrase when editing or sharing.')] : []),
          el('div', { id: 'profile-fields', className: 'stack lined' }, fields.map((key) => {
            const row = profile.fields?.[key] || {};
            const friendly = fieldLabels[key];
            return el('div', { className: 'profile-row' }, [
              el('div', {}, [
                el('h4', {}, friendly ? [friendly, ' ', mono(key)] : [key]),
                text(row.locked ? 'Locked' : displayValue(row.value) || 'Not set'),
              ]),
              check('share-' + key, el('span', { className: 'visually-hidden', text: 'Share ' + (friendly || key) + ' with agents' }), Boolean(row.shareWithAgents), {
                switch: true, ariaLabel: 'Share ' + (friendly || key) + ' with agents', disabled: !row.locked && row.value == null,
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
              button('Edit', () => editProfileField(key, row), { ariaLabel: 'Edit ' + (friendly || key) }),
              el('div', { id: 'edit-field-' + key, className: 'span-all field-editor', hidden: true }),
            ]);
          })),
        ], 'identity'),
        el('div', { className: 'stack' }, [
          panel('Agent projection', profile.agentPreviewMarkdown ? [
            ...(state.offTheRecord ? [empty('Off the record: profile edits and candidate capture are blocked; previously consented read-only fields remain visible.')] : []),
            preview(profile.agentPreviewMarkdown, 'Exact shared profile Markdown'),
            action('Copy agent preview', () => copy(profile.agentPreviewMarkdown), { icon: 'copy' }),
          ] : [empty(state.offTheRecord ? 'Off the record: profile edits are blocked and no fields are currently shared.' : 'No profile fields are visible to agents.')], 'slips'),
          panel('Pending identity candidates', candidates.length ? candidates.map((candidate) => el('article', { className: 'stack' }, [
            el('header', {}, [el('h3', { text: candidate.field }), mono(originLabel(candidate))]),
            text(displayValue(candidate.proposedValue ?? candidate.value)),
            el('div', { className: 'actions' }, [
              button('Review candidate', () => profileCandidateDialog(candidate), { className: 'primary' }),
              action('Reject', () => decideProfileCandidate(candidate, 'rejected', false)),
            ]),
          ])) : [empty('No identity candidates are waiting.')], 'identity'),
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

  const passphraseField = (required = false) => field('Passphrase', input('passphrase', '', {
    type: 'password', required, maxlength: 256, autocomplete: 'off',
  }), true);

  function profileShareDialog(key, checked, expectedVersion) {
    modal('Share ' + key, form([passphraseField(true)], async (data, node) => {
      const passphrase = data.get('passphrase');
      node.elements.passphrase.value = '';
      await updateProfile('/profile/fields/' + key + '/share', 'PATCH', {
        shareWithAgents: checked,
        passphrase,
        expectedVersion: expectedVersion || 1,
      });
      closeModal();
    }, 'Save sharing'));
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
      ? 'Value (JSON object)'
      : key === 'languages'
        ? 'Language tags (comma separated)'
        : (fieldLabels[key] || 'Value');
    const valueControl = key === 'age' ? [
      field('Age', input('age', raw?.value, { type: 'number', min: 0, max: 150, required: true })),
      field('As of', input('asOf', raw?.asOf, { type: 'date', required: true })),
    ] : [field(controlLabel,
      structured ? area('value', raw == null ? '' : JSON.stringify(raw, null, 2), { required: true, maxlength: 8000 }) :
        multilineNote ? area('value', raw ?? '', {
          required: true,
          maxlength: 320,
          rows: 3,
          placeholder: key === 'routine'
            ? 'e.g. 09:00-12:30 deep engineering | Tue/Thu 14:00-16:00 lectures | async reviews after 17:00'
            : 'e.g. Shipping Slipdex v0.4 lineage studio & SQLite FTS5 benchmarks',
        }) :
        input('value', key === 'languages' && Array.isArray(raw) ? raw.join(', ') : raw ?? '', {
          required: true,
          maxlength: key === 'role' ? 320 : 160,
          type: key === 'email' ? 'email' : 'text',
          placeholder: key === 'role' ? 'e.g. Principal Systems Engineer & MSc Researcher' : undefined,
        }), true)];
    const editor = form([
      ...valueControl,
      el('p', { className: 'empty span-all', text: 'A changed value becomes private until you explicitly consent to share it.' }),
      el('div', { className: 'span-all' }, check('confirmShare', 'Share this value with agents', false)),
      ...(mode === 'live' && (state.profile?.encryptedLocked || state.profile?.cryptoMode === 'passphrase') ? [passphraseField(true)] : []),
    ], async (data, node) => {
      let value = clean(data.get('value'));
      if (key === 'role' || key === 'routine' || key === 'focus') {
        value = value.replace(/\s*[\r\n\t]+\s*/g, ' | ').replace(/\s{2,}/g, ' ').trim();
        if (!value || value.length > 320) throw new Error('Enter up to 320 characters.');
      }
      if (key === 'age') value = { value: Number(data.get('age')), asOf: data.get('asOf') };
      if (key === 'languages') value = tagsOf(value);
      if (structured) {
        try {
          value = JSON.parse(value, (name, item) => ['__proto__', 'constructor', 'prototype'].includes(name) ? undefined : item);
        } catch {
          throw new Error('Enter a valid JSON object.');
        }
        if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
          throw new Error('Enter a non-empty JSON object.');
        }
      }
      if (key === 'timezone') {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
        } catch {
          throw new Error('Enter a recognized time zone.');
        }
      }
      if (key === 'languages' && (!value.length || value.length > 16 || value.some((item) => !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(item)))) {
        throw new Error('Enter up to 16 valid language tags.');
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
      notify('Profile field saved.');
    }, 'Save field');
    target.append(editor, button('Cancel', () => {
      target.hidden = true;
      target.replaceChildren();
      target.parentElement.querySelector('button').focus();
    }));
    editor.querySelector('input, textarea')?.focus();
  }

  function profileCandidateDialog(candidate, unlockedPassphrase) {
    const needsPassphrase = mode === 'live' && (state.profile?.encryptedLocked || state.profile?.cryptoMode === 'passphrase');
    if (mode === 'live' && candidate.proposedValue == null && candidate.value == null) {
      modal('Unlock to inspect ' + candidate.field, form([
        el('p', { className: 'empty span-all', text: 'Unlock your profile first to inspect the proposed value before deciding.' }),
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
      }, 'Unlock candidate'));
      return;
    }
    modal('Review ' + candidate.field, form([
      el('div', { className: 'span-all stack' }, [text(displayValue(candidate.proposedValue ?? candidate.value)),
        originLabel(candidate) && mono(originLabel(candidate))]),
      el('div', { className: 'span-all' }, check('share', 'Share approved value with agents', false)),
      ...(needsPassphrase && !unlockedPassphrase ? [passphraseField(true)] : []),
    ], async (data, node) => {
      const passphrase = unlockedPassphrase || data.get('passphrase') || undefined;
      if (node.elements.passphrase) node.elements.passphrase.value = '';
      await decideProfileCandidate(candidate, 'approved', data.has('share'), passphrase);
      closeModal();
    }, 'Approve candidate'));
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
    notify('Identity candidate ' + outcome + '.');
  }

  const ttlOptions = [['900000', '15 minutes'], ['1800000', '30 minutes'], ['3600000', '1 hour']];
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
      field('Vault passphrase', input('passphrase', '', { type: 'password', maxlength: 256, autocomplete: 'off' }), true),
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
      heading('vaults', 'ACCESS CONTROL', 'Vaults & Leases', 'Set vault policies, grant temporary access, and capture sealed notes.',
        button('Create vault', () => vaultDialog(), { icon: 'add', className: 'primary', disabled: !canWrite })),
      el('div', { className: 'split' }, [
        el('div', { className: 'stack' }, [
          panel('Vault policies', [el('div', { className: 'stack lined' }, [...listed, sealed].map((vault) => el('div', { className: 'row vault-row' }, [
            el('div', { className: 'stack vault-name' }, [el('h3', { text: vault.name }),
              el('div', { className: 'badges' }, [badge(vault.encryptionTier || 'open', vault.encryptionTier === 'open' ? 'good' : 'accent'),
                badge(vault.mode || 'read-write'), vault.locked && badge('Locked')])]),
            vault.name !== 'sealed-journal' && vault.name !== 'personal-profile' && button('Edit policy', () => vaultDialog(vault)),
          ])))], 'lock'),
          panel('Session controls', [
            check('off-record', 'Off the record', Boolean(state.offTheRecord), { switch: true, disabled: !canWrite,
              change: (event) => applySwitch(event, () => toggleOffRecord(event.target.checked)) }),
            action('PANIC LOCK ALL', async () => {
              lockJournal();
              if (mode === 'live') {
                const result = await api('/leases/panic-lock', 'POST', {});
                state.leases = [];
                notify('Cleared ' + result.clearedLeases + ' leases and ' + result.clearedKeys + ' keys.');
              } else {
                state.leases = [];
                notify('All local leases cleared.');
              }
              renderVaults();
            }, { className: 'danger-button', icon: 'lock', disabled: !canWrite }),
          ], 'lock'),
          renderJournal(),
        ]),
        el('div', { className: 'stack' }, [
          panel('Grant session lease', [form([
            field('Vault', leaseVaultSelect),
            field('Target session ID', input('sessionId', '*', { maxlength: 128, required: true })),
            field('Scope', select('scope', ['read', 'read-write'], 'read')),
            field('Time to live', select('ttlMs', ttlOptions, '1800000')),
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
            } else throw new Error('Open a workspace to grant a lease.');
            await loadLeases();
            renderLeaseTable();
            notify('Session lease granted.');
          }, 'Grant lease')], 'lock'),
          panel('Active leases', [el('div', { id: 'lease-table' })], 'health'),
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
    modal(editing ? 'Edit ' + vault.name + ' policy' : 'Create vault', form([
      ...(!editing ? [field('Vault name', input('name', '', { required: true, maxlength: 72, autofocus: true }), true)] : []),
      field('Access mode', modeControl),
      field('Privacy tier', tierControl),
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
        throw new Error('Enter a valid text vault name.');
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
        if (all(state.vaults).some((item) => item.name === name)) throw new Error('A vault with this name already exists.');
        state.vaults = [...all(state.vaults), { name, ...payload }];
      }
      closeModal();
      renderVaults();
      notify(editing ? 'Vault policy saved.' : 'Vault created.');
    }, editing ? 'Save policy' : 'Create vault'));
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
    leaseTimers = [];
    const leases = all(state.leases).filter((lease) => expires(lease) > Date.now());
    if (!leases.length) {
      target.replaceChildren(empty('No active session leases.'));
      return;
    }
    target.replaceChildren(el('table', { className: 'lease-table', 'aria-label': 'Active session leases' }, [
      el('thead', {}, el('tr', {}, ['Vault / session', 'Scope', 'Time left', 'Action'].map((label) => el('th', { scope: 'col', text: label })))),
      el('tbody', {}, leases.map((lease) => {
        const gauge = meter([[1, 'meter-lease']], 'Lease time remaining');
        const time = el('time', { className: 'technical' });
        const row = el('tr', {}, [
          el('td', {}, [el('strong', { text: lease.vault }), el('p', { className: 'technical', text: lease.sessionId })]),
          el('td', { text: lease.scope }), el('td', {}, [time, gauge]),
          el('td', {}, action('Revoke', async () => {
            const id = lease.leaseId ?? lease.id;
            if (mode === 'live') await api('/leases/' + pathPart(id), 'DELETE');
            state.leases = all(state.leases).filter((item) => (item.leaseId ?? item.id) !== id);
            renderLeaseTable();
            notify('Session lease revoked.');
          })),
        ]);
        leaseTimers.push({ lease, gauge, time });
        return row;
      })),
    ]));
    tickLeases();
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
      gauge.setAttribute('aria-label', label + ' remaining');
      gauge.lastElementChild.setAttribute('width', clamp(remaining / Math.max(end - start, 1), 0, 1) * 400);
    }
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
    if (!journalKeys) throw new Error('Initialize the sealed journal first.');
    const key = await phraseKey(phrase, journalKeys.salt, 'decrypt');
    let unpacked;
    try {
      unpacked = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: journalKeys.iv }, key, journalKeys.wrapped));
    } catch {
      throw new Error('The passphrase did not unlock the journal.');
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
    const capture = form([field('Private entry', area('text', '', { rows: 3, required: true, maxlength: 16000 }))], async (data, node) => {
      requireWrite();
      const value = clean(data.get('text'));
      if (!value) throw new Error('Enter a journal note.');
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
      if (receiptNode) receiptNode.textContent = 'Receipt ' + receipt;
    }, 'Seal entry', { className: 'stack' });
    const reveal = form([field('Passphrase', input('passphrase', '', {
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
        if (phrase.length < 8) throw new Error('Use at least eight characters for the journal passphrase.');
        if (mode === 'live') await api('/sealed/init', 'POST', { passphrase: phrase });
        else await initStaticJournal(phrase);
        state.sealedStatus = { initialized: true, bootstrapPending: false };
      }
      if (active === 'vaults') renderVaults();
    }, initialized ? 'Unlock journal' : 'Initialize journal', { className: 'stack' });
    return panel('Sealed Journal', [
      empty(sealedEntries
        ? 'Decrypted entries are visible in this tab until you lock or leave the workbench.'
        : bootstrapPending
          ? 'Bootstrap entries are sealed on disk. Set a journal passphrase below to finish setup and unlock them.'
          : 'Entries can be captured while the journal is locked. The receipt identifies your submission.'),
      ...(canCapture ? [capture, el('p', { className: 'technical', id: 'journal-receipt', role: 'status' })] : []),
      ...(mode !== 'unavailable' ? [sealedEntries ? button('Lock journal', () => lockJournal(), { className: 'danger-button', icon: 'lock' }) : reveal] : []),
      ...(state.demo && initialized && !sealedEntries ? [text('Demo passphrase: ' + demoPassphrase, 'technical')] : []),
      el('div', { id: 'sealed-readout', className: 'stack lined', hidden: !sealedEntries }, sealedEntries ? (
        sealedEntries.length ? sealedEntries.map((entry) => el('article', { className: 'stack' }, [
          mono(entry.receipt + (when(entry.capturedAt) ? ' / ' + when(entry.capturedAt) : '')), preview(entry.text, 'Decrypted journal entry'),
        ])) : [empty('The journal is empty.')]) : []),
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
      if (!found) throw new Error('Session timeline is unavailable in this workspace.');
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
    modal('Distill Turn #' + turn.turnIndex + ' to slip', form([
      el('p', { className: 'technical span-all', text: sessionData.harness + ' / ' + sessionData.sessionId + ' / turn #' + turn.turnIndex }),
      field('Title', input('title', clean(turn.summary).slice(0, 96), { maxlength: 96, required: true, autofocus: true }), true),
      field('Text', area('text', defaultText.length >= 15 ? defaultText : defaultText + ' (distilled session insight)', { rows: 4, required: true, minlength: 3, maxlength: 8000 }), true),
      field('Vault', select('vault', vaultNames(), 'engineering')),
      field('Kind', select('kind', kinds, 'decision')),
      field('Domain', input('domain', 'general', { maxlength: 64, required: true })),
      field('Tags', input('tags', sessionData.harness, { placeholder: 'Comma-separated tags' })),
      field('Fix (optional)', input('fix', '', { maxlength: 2000 }), true),
      field('Rationale (optional)', input('rationale', '', { maxlength: 2000 }), true),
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
      notify('Distilled turn #' + turn.turnIndex + ' to slip.');
      if (created) await showSlip({ ...created, vault: payload.vault });
    }, 'Save distilled slip'));
  }

  function forkDialog(sessionData, turnIndex) {
    const resultHost = el('div', { className: 'stack span-all', hidden: true });
    const f = form([
      el('p', { className: 'technical span-all', text: sessionData.harness + ' / ' + sessionData.sessionId + ' / Fork at Turn #' + turnIndex }),
      field('Branch goal', input('branchGoal', 'Explore alternative design without context bloat', { maxlength: 240, required: true, autofocus: true }), true),
      field('Vault context', select('vault', vaultNames(), 'engineering')),
      field('Context budget (tokens)', input('budget', '1000', { type: 'number', min: 200, max: 4000, required: true })),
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
        el('h3', { text: 'Compiled Fork Capsule' }),
        preview(capsule.markdown, 'Fork capsule Markdown'),
        el('div', { className: 'actions' }, [
          action('Copy capsule', () => copy(capsule.markdown), { className: 'primary', icon: 'copy' }),
          action('Copy starter prompt', () => copy(capsule.starterPrompt), { icon: 'copy' }),
          button('Download .md', () => download('fork-' + sessionData.sessionId + '-turn-' + upToTurn + '.md', capsule.markdown, 'text/markdown'), { icon: 'download' }),
        ]),
      );
    }, 'Compile fork capsule');
    modal('Fork from Turn #' + turnIndex, el('div', { className: 'stack' }, [f, resultHost]));
  }

  function renderSessions() {
    const list = filteredSessions();
    if (!timeline && list.length && mode === 'static') {
      const firstId = list[0].sessionId;
      timeline = state.sessionTimelines?.[firstId] || null;
    }
    $('sessions').replaceChildren(
      heading('sessions', 'PROVENANCE & BRANCHING', 'Sessions & Fork', 'Inspect multi-harness transcripts, distill turns into slips, or compile clean Turn #N fork capsules.'),
      el('div', { className: 'bench-toolbar' }, [
        el('div', { className: 'filter-strip', 'aria-label': 'Harness filter' },
          [['', 'All harnesses'], ...harnesses.map((h) => [h, h])].map(([val, label]) => el('button', {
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
        panel('Discovered sessions', list.length ? [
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
        ] : [empty('No local harness transcripts matched this filter.')], 'fork'),
        panel('Conversation stream & fork studio', timeline ? [
          el('header', {}, [
            mono(timeline.harness + ' / ' + timeline.sessionId),
            el('h3', { text: timeline.title || timeline.sessionId }),
          ]),
          all(timeline.turns).length ? el('div', { className: 'stack lined turn-stream' }, all(timeline.turns).map((turn) => el('article', { className: 'stack turn' }, [
            el('div', { className: 'row' }, [
              badge('Turn #' + turn.turnIndex, 'accent'),
              badge(turn.role || 'turn'),
              turn.timestamp && mono(when(turn.timestamp)),
            ]),
            turn.summary && el('strong', { text: turn.summary }),
            (turn.textPreview || turn.text) && preview(turn.textPreview || turn.text, 'Turn #' + turn.turnIndex + ' preview'),
            ...(all(turn.filesTouched).length ? [el('div', { className: 'badges' }, all(turn.filesTouched).map((f) => badge(f)))] : []),
            ...(all(turn.linkedSlips).length ? [el('div', { className: 'actions' }, all(turn.linkedSlips).map((linked) =>
              button('Linked ' + (linked.vault || 'engineering') + '#' + linked.id, () => showSlip({ vault: linked.vault || 'engineering', id: linked.id }))))] : []),
            el('div', { className: 'actions' }, [
              button('Distill to Slip', () => distillDialog(timeline, turn), { className: 'primary' }),
              button('Fork From Turn #' + turn.turnIndex, () => forkDialog(timeline, turn.turnIndex), { icon: 'fork' }),
            ]),
          ]))) : empty('No turns parsed in this transcript.'),
        ] : [empty(list.length ? 'Select a session on the left to inspect turns or compile a Fork Capsule.' : 'No sessions loaded.')], 'fork'),
      ]),
    );
  }

  function auditScoreOf(audit) {
    if (!audit) return 100;
    if (typeof audit.score === 'number') return clamp(Math.round(audit.score), 0, 100);
    const errs = all(audit.errors || audit.findings?.filter((f) => f.severity === 'error')).length;
    const warns = all(audit.warnings || audit.findings?.filter((f) => f.severity === 'warning')).length;
    return clamp(100 - errs * 20 - warns * 5, 0, 100);
  }

  function parseFindingSource(source) {
    const raw = String(source || '').trim();
    const match = raw.match(/^([a-z0-9:_-]+)#(\d+)$/i);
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
    const findings = [
      ...all(audit.findings),
      ...all(audit.errors).map((item) => (typeof item === 'string' ? { ruleId: 'BRAIN-ERR', severity: 'error', message: item } : { severity: 'error', ...item })),
      ...all(audit.warnings).map((item) => (typeof item === 'string' ? { ruleId: 'BRAIN-WARN', severity: 'warning', message: item } : { severity: 'warning', ...item })),
    ];
    const contradictions = all(stale.contradictionCandidates);
    const codeGates = all(stale.codeGateCandidates);
    const visibleFindings = findings.slice(0, 12);
    const hiddenFindingCount = Math.max(0, findings.length - visibleFindings.length);

    $('hygiene').replaceChildren(
      heading('hygiene', 'INTEGRITY & INTEROP', 'Hygiene & Bridge', 'Audit BRAIN-001..008 invariants, resolve contradictions, and sync across 8 agent ecosystems.',
        mode === 'live' ? action('Re-run audit', async () => {
          state.hygiene = await api('/hygiene');
          renderHygiene();
          notify('Hygiene audit refreshed.');
        }) : null),
      el('div', { className: 'split' }, [
        el('div', { className: 'stack' }, [
          panel('BRAIN-001..008 health & doctor', [
            el('div', { className: 'score-line' }, [
              el('strong', { className: scoreTone, text: score + '/100' }),
              mono((doctor.sqliteVersion ? 'SQLite ' + doctor.sqliteVersion + ' · ' : '') + (doctor.ok === false ? 'Advisory active' : 'Catalog & FTS5 rank=1 verified')),
            ]),
            audit.summary ? text(audit.summary, 'technical') : null,
            meter([[score / 100, meterTone]], 'Hygiene score ' + score + ' of 100'),
            findings.length ? el('ul', { className: 'report-list stack' }, visibleFindings.map((item) => {
              const code = item.ruleId || item.rule || item.code || item.severity || 'finding';
              const ref = parseFindingSource(item.source);
              const detailText = [item.message || item.detail || '', item.snippet ? '"' + item.snippet + '"' : ''].filter(Boolean).join(': ');
              return el('li', { className: 'report-row' }, [
                badge(code, item.severity === 'error' ? 'accent' : ''),
                item.source ? mono(item.source) : null,
                el('span', { className: 'report-text', text: detailText || JSON.stringify(item) }),
                ref ? button('Open #' + ref.id, () => showSlip(ref).catch((error) => notify(error.message))) : null,
              ]);
            })) : text('Zero BRAIN-001..008 errors or hygiene warnings detected.'),
            hiddenFindingCount > 0 ? text('+' + hiddenFindingCount + ' more warning(s) via `slipdex audit`.', 'technical') : null,
          ], 'health'),
          panel('Contradiction resolver', contradictions.length ? contradictions.map((pair) => {
            const left = pair.a || pair.left || pair.first || {};
            const right = pair.b || pair.right || pair.second || {};
            return el('article', { className: 'stack' }, [
              mono((pair.domain || domainOf(left)) + (pair.reason ? ' · ' + pair.reason : ' · Overlapping domain/tags')),
              el('div', { className: 'split' }, [
                el('div', { className: 'stack' }, [
                  badge((left.vault || 'engineering') + '#' + left.id, 'accent'),
                  el('strong', { text: titleOf(left) }),
                  text(left.text || ''),
                  left.id && button('Inspect #' + left.id, () => showSlip({ vault: left.vault || 'engineering', id: left.id })),
                ]),
                el('div', { className: 'stack' }, [
                  badge((right.vault || 'engineering') + '#' + right.id, 'accent'),
                  el('strong', { text: titleOf(right) }),
                  text(right.text || ''),
                  right.id && button('Inspect #' + right.id, () => showSlip({ vault: right.vault || 'engineering', id: right.id })),
                ]),
              ]),
            ]);
          }) : [empty('No unresolved contradiction pairs detected across active slips.')], 'health'),
          panel('Code-Gate candidates (repeat >= 2)', codeGates.length ? codeGates.map((item) => el('div', { className: 'row' }, [
            badge('repeat ' + (item.repeatCount ?? item.repeat_count ?? 2) + 'x', 'accent'),
            el('strong', { text: titleOf(item) }),
            item.id && button('Open slip', () => showSlip({ vault: item.vault || 'engineering', id: item.id })),
          ])) : [empty('No recurring gotchas awaiting Code-Gate promotion.')], 'slips'),
        ]),
        el('div', { className: 'stack' }, [
          panel('8-Ecosystem Import / Export Bridge', [
            form([
              field('Direction', select('direction', [['export', 'Export from Slipdex'], ['import', 'Import into Slipdex']], 'export')),
              field('Adapter format', select('format', adapters, 'obsidian')),
              field('Vault', select('vault', vaultNames(), 'engineering')),
              field('Local filesystem path', input('targetPath', './slipdex-obsidian-export', { required: true, maxlength: 260 }), true),
              check('dryRun', 'Dry-run preview (validate without writing)', true),
              check('includeSharedProfile', 'Include consented Shared Profile on export', false),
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
              notify((dryRun ? 'Dry-run ' : '') + direction + ' completed (' + format + ').');
            }, 'Run bridge operation'),
            ...(bridgeReport ? [preview(JSON.stringify(bridgeReport, null, 2), 'Bridge execution report')] : []),
          ], 'atlas'),
        ]),
      ]),
    );
  }

  function openCommandPalette() {
    const queryInput = input('palette', '', {
      type: 'search',
      placeholder: 'Jump to workbench, slip title, session, or action…',
      autofocus: true,
      'aria-label': 'Command palette search',
    });
    const resultsBox = el('div', { className: 'stack', role: 'group', 'aria-label': 'Matching commands and slips' });

    const baseCommands = [
      ...workbenches.map(([id, label]) => ({
        title: 'Go to ' + label,
        meta: 'Workbench',
        run: () => { closeModal(); navigate(id, true); },
      })),
      { title: 'Create new slip', meta: 'Action', run: () => slipDialog() },
      { title: 'Switch light / dark theme', meta: 'Appearance', run: () => { closeModal(); toggleTheme(); } },
      { title: 'Export Obsidian .canvas lineage map', meta: 'Export', run: () => { closeModal(); canvasExport(); } },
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
      }, [el('span', { text: item.title }), mono(item.meta)])) : [empty('No matching commands or slips.')]));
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
    modal('Command palette', el('div', { className: 'stack', 'data-palette': 'true' }, [queryInput, resultsBox]));
    queryInput.focus();
  }

  function init() {
    buildNav();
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
    window.addEventListener('resize', () => {
      if (window.innerWidth > 899 && $('rail').dataset.open === 'true') drawer(false);
    });
    function sendHeartbeat() {
      if (mode !== 'live' || !sessionToken || document.visibilityState !== 'visible') return;
      void api('/api/ping', { method: 'POST', body: '{}' }).catch(() => null);
    }
    setInterval(sendHeartbeat, 45000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sendHeartbeat();
    });
    setInterval(tickLeases, 1000);
    bindGraph();
    navigate('constellation', false);
    void bootstrap().then(() => {
      if (state.graph) state.graph = normalizeGraph(state.graph);
      renderAtlas();
      rebuildGraph();
      renderActive();
    });
  }

  init();
})();



import '@fontsource/inter-tight/latin-400.css';
import '@fontsource/inter-tight/latin-500.css';
import '@fontsource/inter-tight/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import './style.css';

import { createChart } from './chart.js';
import { evaluateAlerts, newlyActive, normalizeRules, tone } from './lib/alerts.js';
import { formatBytes, formatClock, formatPercent, formatRate, formatUptime, niceMaxBytes } from './lib/format.js';
import { WINDOWS, appendSample, windowed } from './lib/series.js';
import { connectStream } from './lib/stream.js';

const $ = (s) => document.querySelector(s);
const RULES_KEY = 'server-monitor:rules:v1';
const TOKEN_KEY = 'server-monitor:token';
const MAX_HISTORY = 1200;

const state = {
  info: null,
  history: [],
  window: 300,
  paused: false,
  rules: loadRules(),
  alerts: [],
  token: takeToken(),
  notify: false,
};

function loadRules() {
  try {
    return normalizeRules(JSON.parse(localStorage.getItem(RULES_KEY) ?? 'null'));
  } catch {
    return normalizeRules(null);
  }
}

/** Token vindo da URL (?token=) vai para a sessão e sai da barra de endereço. */
function takeToken() {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('token');
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    url.searchParams.delete('token');
    history.replaceState(null, '', url);
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? '';
}

function api(path) {
  return fetch(path, { headers: state.token ? { Authorization: `Bearer ${state.token}` } : {} });
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

// ------------------------------------------------------------------ gráficos

const percentTicks = () => [0, 0.25, 0.5, 0.75, 1];
const charts = {
  cpu: createChart($('#chart-cpu'), {
    label: 'Uso de CPU nos últimos minutos',
    series: [{ key: 'cpu', label: 'CPU', cls: 'is-a', value: (s) => s.cpu.total }],
    max: () => 1,
    ticks: percentTicks,
    format: (v) => formatPercent(v),
    axis: (v) => `${Math.round(v * 100)}%`,
  }),
  memory: createChart($('#chart-memory'), {
    label: 'Uso de memória nos últimos minutos',
    series: [{ key: 'memory', label: 'Memória', cls: 'is-a', value: (s) => s.memory.percent }],
    max: () => 1,
    ticks: percentTicks,
    format: (v) => formatPercent(v),
    axis: (v) => `${Math.round(v * 100)}%`,
  }),
  network: createChart($('#chart-network'), {
    label: 'Tráfego de rede nos últimos minutos',
    series: [
      { key: 'rx', label: 'Recebendo', cls: 'is-a', value: (s) => s.network?.rx ?? null },
      { key: 'tx', label: 'Enviando', cls: 'is-b', value: (s) => s.network?.tx ?? null },
    ],
    max: (values) => niceMaxBytes(Math.max(0, ...values)),
    ticks: (max) => [0, max / 2, max],
    format: (v) => formatRate(v),
    axis: (v) => formatBytes(v, 0).replace(' ', ' '),
  }),
};

for (const button of document.querySelectorAll('[data-table]')) {
  button.addEventListener('click', () => {
    const show = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(show));
    button.textContent = show ? 'Ver gráfico' : 'Ver valores';
    charts[button.dataset.table].toggleTable(show);
  });
}

// ------------------------------------------------------------------ cartões

function card(el, { title, value, sub, fraction, threshold, extra }) {
  const t = threshold ? tone(fraction, threshold) : 'ok';
  el.className = `card is-${t}`;
  el.replaceChildren(
    ...[
    h('h2', { class: 'card__title', text: title }),
    h('p', { class: 'card__value' }, value, t !== 'ok' ? h('span', { class: 'card__flag', text: t === 'critical' ? ' ▲ acima do limite' : ' ● perto do limite' }) : null),
    fraction !== undefined ? h('div', { class: 'meter', role: 'presentation' }, h('span', { style: `width:${Math.min(100, fraction * 100)}%` })) : null,
    h('p', { class: 'card__sub', text: sub }),
    extra,
    ].filter(Boolean), // replaceChildren escreveria "null" como texto
  );
}

function renderCards(s) {
  const rule = (id) => state.rules.find((r) => r.id === id && r.enabled)?.threshold;
  card($('#card-cpu'), {
    title: 'CPU',
    value: formatPercent(s.cpu.total),
    fraction: s.cpu.total,
    threshold: rule('cpu'),
    sub: s.load ? `carga média ${s.load.map((v) => v.toFixed(2).replace('.', ',')).join(' · ')}` : `${state.info.cores} núcleos`,
  });
  card($('#card-memory'), {
    title: 'Memória',
    value: formatPercent(s.memory.percent),
    fraction: s.memory.percent,
    threshold: rule('memory'),
    sub: `${formatBytes(s.memory.used)} de ${formatBytes(s.memory.total)}`,
  });
  const fullest = s.disks.reduce((a, d) => (!a || d.percent > a.percent ? d : a), null);
  card($('#card-disk'), {
    title: s.disks.length > 1 ? `Disco (${s.disks.length} volumes)` : `Disco ${fullest?.path ?? ''}`,
    value: fullest ? formatPercent(fullest.percent) : '—',
    fraction: fullest?.percent,
    threshold: rule('disk'),
    sub: fullest ? `${formatBytes(fullest.free)} livres de ${formatBytes(fullest.total)}` : 'sem leitura de disco',
    extra:
      s.disks.length > 1
        ? h('ul', { class: 'volumes' }, s.disks.map((d) => h('li', {}, h('span', { text: d.path }), h('span', { text: formatPercent(d.percent, 0) }))))
        : null,
  });
  card($('#card-network'), {
    title: 'Rede',
    value: s.network ? `↓ ${formatRate(s.network.rx)}` : '—',
    sub: s.network ? `↑ ${formatRate(s.network.tx)}` : 'calculando… (precisa de duas leituras)',
  });

  $('#cores').replaceChildren(
    ...s.cpu.cores.map((v, i) =>
      h('div', { class: `core is-${tone(v, rule('cpu') ?? 2)}`, title: `Núcleo ${i + 1}: ${formatPercent(v, 0)}` }, h('span', { style: `height:${Math.max(4, v * 100)}%` }), h('small', { text: String(i + 1) })),
    ),
  );
}

// ------------------------------------------------------------------ alertas

function renderRules() {
  $('#rule-fields').replaceChildren(
    ...state.rules.map((r) =>
      h(
        'div',
        { class: 'rule', role: 'group', 'aria-label': `Alerta de ${r.label}` },
        h('label', { class: 'rule__name' }, h('input', { type: 'checkbox', 'data-rule': r.id, 'data-field': 'enabled', checked: r.enabled }), ` ${r.label}`),
        h('label', {}, 'acima de ', h('input', { type: 'number', min: '10', max: '100', step: '1', value: String(Math.round(r.threshold * 100)), 'data-rule': r.id, 'data-field': 'threshold', 'aria-label': `${r.label}: limite em %` }), ' %'),
        h('label', {}, 'por ', h('input', { type: 'number', min: '0', max: '600', step: '5', value: String(r.seconds), 'data-rule': r.id, 'data-field': 'seconds', 'aria-label': `${r.label}: segundos` }), ' s'),
      ),
    ),
  );
}

$('#rules').addEventListener('change', (e) => {
  const input = e.target.closest('[data-rule]');
  if (!input) return;
  const raw = state.rules.map((r) => ({ ...r }));
  const rule = raw.find((r) => r.id === input.dataset.rule);
  if (input.dataset.field === 'enabled') rule.enabled = input.checked;
  if (input.dataset.field === 'threshold') rule.threshold = Number(input.value) / 100;
  if (input.dataset.field === 'seconds') rule.seconds = Math.round(Number(input.value));
  state.rules = normalizeRules(raw);
  localStorage.setItem(RULES_KEY, JSON.stringify(state.rules));
  renderRules(); // valores inválidos voltam ao último válido
  refreshAlerts();
});

$('#notify').addEventListener('change', async (e) => {
  if (!e.target.checked) return (state.notify = false);
  if (!('Notification' in window)) {
    e.target.checked = false;
    return;
  }
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  state.notify = permission === 'granted';
  e.target.checked = state.notify;
});

function refreshAlerts() {
  const active = evaluateAlerts(state.history, state.rules);
  if (state.notify) {
    for (const a of newlyActive(state.alerts, active)) new Notification(`${state.info?.hostname ?? 'Servidor'}: ${a.label} em ${formatPercent(a.value, 0)}`, { body: `Acima de ${formatPercent(a.threshold, 0)}` });
  }
  state.alerts = active;
  $('#alerts').replaceChildren(
    ...(active.length
      ? active.map((a) =>
          h('li', { class: 'alert' }, h('span', { class: 'alert__icon', 'aria-hidden': 'true', text: '▲' }), h('span', {}, h('strong', { text: `${a.label} em ${formatPercent(a.value, 0)}` }), h('small', { text: ` acima de ${formatPercent(a.threshold, 0)} desde ${formatClock(a.since)}` }))),
        )
      : [h('li', { class: 'alert alert--ok' }, h('span', { class: 'alert__icon', 'aria-hidden': 'true', text: '✓' }), 'Tudo dentro dos limites')]),
  );
}

// ------------------------------------------------------------------ processos

let procsTimer;
async function loadProcesses() {
  clearTimeout(procsTimer);
  if (!document.hidden && $('#procs-auto').checked) procsTimer = setTimeout(loadProcesses, 5000);
  try {
    const res = await api('/api/processes');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    $('#procs-sub').textContent = `${data.total} em execução · os 15 que mais usam CPU${data.warmingUp ? ' (CPU aparece a partir da próxima leitura)' : ''} · ${formatClock(data.at)}`;
    $('#procs tbody').replaceChildren(
      ...data.processes.map((p) =>
        h('tr', {}, h('td', { class: 'proc', text: p.name }), h('td', { class: 'num mono', text: String(p.pid) }), h('td', { class: 'num mono', text: formatPercent(p.cpu) }), h('td', { class: 'num mono', text: formatBytes(p.memory) })),
      ),
    );
  } catch (error) {
    $('#procs-sub').textContent = error.message || 'Não foi possível listar os processos.';
  }
}
$('#procs-auto').addEventListener('change', loadProcesses);
document.addEventListener('visibilitychange', () => !document.hidden && loadProcesses());

// ------------------------------------------------------------------ tela

function renderHost() {
  const i = state.info;
  const last = state.history.at(-1);
  $('#host').replaceChildren(
    h('strong', { text: i.hostname }),
    h('span', { text: `${i.os} · ${i.arch}` }),
    h('span', { text: `${i.cores} × ${i.cpuModel}` }),
    ...(last ? [h('span', { text: `ligado há ${formatUptime(last.uptime)}` })] : []),
  );
}

let frame = 0;
function render() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const last = state.history.at(-1);
    if (!last) return;
    const samples = windowed(state.history, state.window);
    renderCards(last);
    renderHost();
    for (const chart of Object.values(charts)) chart.update(samples, state.window);
  });
}

const STATUS_TEXT = { connecting: 'conectando…', live: 'ao vivo', reconnecting: 'reconectando…', offline: 'desconectado', paused: 'pausado' };
let connection = 'connecting';
function setStatus(status) {
  connection = status;
  const shown = state.paused && status === 'live' ? 'paused' : status;
  $('#status').textContent = STATUS_TEXT[shown];
  $('#status').dataset.state = shown;
}

$('#windows').replaceChildren(
  ...WINDOWS.map((w) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(w.key === state.window), text: w.label });
    b.addEventListener('click', () => {
      state.window = w.key;
      for (const other of $('#windows').children) other.setAttribute('aria-pressed', String(other === b));
      render();
    });
    return b;
  }),
);

$('#pause').addEventListener('click', () => {
  state.paused = !state.paused;
  $('#pause').setAttribute('aria-pressed', String(state.paused));
  $('#pause').textContent = state.paused ? 'Retomar' : 'Pausar';
  setStatus(connection);
  if (!state.paused) render();
});

window.addEventListener('resize', render);

// ------------------------------------------------------------------ início

let stream;
async function start() {
  let res;
  try {
    res = await api('/api/info');
  } catch {
    res = null;
  }
  if (!res || res.status >= 500 || (res.status === 404 && !res.headers.get('content-type')?.includes('json'))) {
    $('#offline').hidden = false;
    setStatus('offline');
    setTimeout(start, 3000);
    return;
  }
  if (res.status === 401) {
    $('#gate').hidden = false;
    $('#token').focus();
    if (state.token) $('#token-error').textContent = 'Token recusado pelo servidor.';
    return;
  }
  $('#offline').hidden = true;
  $('#gate').hidden = true;
  state.info = await res.json();
  document.title = `${state.info.hostname} — Vigia`;

  const hist = await (await api('/api/history?limit=600')).json();
  state.history = hist.samples ?? [];
  $('#dashboard').hidden = false;
  renderRules();
  refreshAlerts();
  render();
  loadProcesses();

  stream?.close();
  stream = connectStream(`/api/stream${state.token ? `?token=${encodeURIComponent(state.token)}` : ''}`, {
    onStatus: setStatus,
    onSample(sample) {
      state.history = appendSample(state.history, sample, MAX_HISTORY);
      refreshAlerts();
      if (!state.paused) render();
    },
  });
}

$('#token-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = $('#token').value.trim();
  if (!value) {
    $('#token-error').textContent = 'Informe o token.';
    return;
  }
  state.token = value;
  sessionStorage.setItem(TOKEN_KEY, value);
  $('#token-error').textContent = '';
  start();
});

start();

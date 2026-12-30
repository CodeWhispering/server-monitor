// Gráfico de linha em SVG para séries ao vivo.
// Uma escala só, linha de 2 px, eixo zero na base, mira com dica e tabela alternativa.

import { formatClock } from './lib/format.js';
import { downsample } from './lib/series.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/**
 * @param {HTMLElement} container
 * @param {{ label: string, series: { key: string, label: string, cls: string, value: (s: object) => number|null }[],
 *   max: (values: number[]) => number, ticks: (max: number) => number[], format: (v: number) => string, axis: (v: number) => string }} options
 */
export function createChart(container, options) {
  const height = 180;
  const pad = { top: 8, right: 8, bottom: 22, left: 56 };
  const box = document.createElement('div');
  box.className = 'chart__box';
  const svg = svgEl('svg', { role: 'img', 'aria-label': options.label, height });
  const grid = svgEl('g', { class: 'chart__grid' });
  const paths = options.series.map((s) => svgEl('path', { class: `chart__line ${s.cls}` }));
  const areas = options.series.length === 1 ? [svgEl('path', { class: `chart__area ${options.series[0].cls}` })] : [];
  const cross = svgEl('line', { class: 'chart__cross', y1: pad.top, y2: height - pad.bottom, visibility: 'hidden' });
  svg.append(grid, ...areas, ...paths, cross);
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.hidden = true;
  const table = document.createElement('div');
  table.className = 'table-wrap chart__table';
  table.hidden = true;
  box.append(svg, tip);
  container.append(box, table);

  let points = [];
  let width = 600;
  let windowSeconds = 300;
  let hoverX = null;

  const x = (t, t0) => pad.left + ((t - t0) / (windowSeconds * 1000)) * (width - pad.left - pad.right);
  let yScale = () => 0;

  function render(samples) {
    width = Math.max(240, box.clientWidth || width);
    svg.setAttribute('width', width);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const end = samples.at(-1)?.t ?? 0;
    const t0 = end - windowSeconds * 1000;
    const maxPoints = Math.floor((width - pad.left - pad.right) / 2);
    points = samples;
    const values = samples.flatMap((s) => options.series.map((se) => se.value(s))).filter((v) => Number.isFinite(v));
    const max = options.max(values);
    yScale = (v) => pad.top + (1 - Math.min(v, max) / max) * (height - pad.top - pad.bottom);

    grid.replaceChildren(
      ...options.ticks(max).flatMap((v) => [
        svgEl('line', { x1: pad.left, x2: width - pad.right, y1: yScale(v), y2: yScale(v), class: v === 0 ? 'is-zero' : '' }),
        Object.assign(svgEl('text', { x: pad.left - 8, y: yScale(v), dy: '0.32em', 'text-anchor': 'end' }), { textContent: options.axis(v) }),
      ]),
      ...[0, 0.5, 1].map((f) =>
        Object.assign(svgEl('text', { x: pad.left + f * (width - pad.left - pad.right), y: height - 6, 'text-anchor': f === 0 ? 'start' : f === 1 ? 'end' : 'middle' }), {
          textContent: f === 1 ? 'agora' : `−${Math.round((1 - f) * windowSeconds) >= 60 ? `${Math.round(((1 - f) * windowSeconds) / 60)} min` : `${Math.round((1 - f) * windowSeconds)} s`}`,
        }),
      ),
    );

    options.series.forEach((s, i) => {
      const pts = downsample(
        samples.map((smp) => ({ t: smp.t, v: s.value(smp) })).filter((p) => Number.isFinite(p.v)),
        maxPoints,
      );
      const d = pts.map((p, j) => `${j ? 'L' : 'M'}${x(p.t, t0).toFixed(1)},${yScale(p.v).toFixed(1)}`).join('');
      paths[i].setAttribute('d', d);
      if (areas[i] && pts.length) {
        areas[i].setAttribute('d', `${d}L${x(pts.at(-1).t, t0).toFixed(1)},${yScale(0)}L${x(pts[0].t, t0).toFixed(1)},${yScale(0)}Z`);
      }
    });
    if (hoverX !== null) showTip(hoverX);
    if (!table.hidden) renderTable();
  }

  function nearest(px) {
    if (!points.length) return null;
    const end = points.at(-1).t;
    const t0 = end - windowSeconds * 1000;
    let best = points[0];
    for (const p of points) if (Math.abs(x(p.t, t0) - px) < Math.abs(x(best.t, t0) - px)) best = p;
    return { sample: best, x: x(best.t, t0) };
  }

  function showTip(px) {
    const hit = nearest(px);
    if (!hit) return;
    cross.setAttribute('x1', hit.x);
    cross.setAttribute('x2', hit.x);
    cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.replaceChildren(
      Object.assign(document.createElement('strong'), { textContent: formatClock(hit.sample.t) }),
      ...options.series.map((s) => {
        const row = document.createElement('span');
        if (options.series.length > 1) row.append(Object.assign(document.createElement('span'), { className: `swatch ${s.cls}` }));
        row.append(`${s.label}: ${options.format(s.value(hit.sample))}`);
        return row;
      }),
    );
    tip.style.left = `${Math.min(hit.x + 12, width - 170)}px`;
    tip.style.top = '8px';
  }

  function renderTable() {
    const rows = points.slice(-10).reverse();
    const t = document.createElement('table');
    t.className = 'table';
    t.innerHTML = '<thead><tr><th scope="col">Horário</th></tr></thead><tbody></tbody>';
    for (const s of options.series) t.tHead.rows[0].append(Object.assign(document.createElement('th'), { scope: 'col', className: 'num', textContent: s.label }));
    for (const smp of rows) {
      const tr = t.tBodies[0].insertRow();
      tr.insertCell().textContent = formatClock(smp.t);
      for (const s of options.series) Object.assign(tr.insertCell(), { className: 'num', textContent: options.format(s.value(smp)) });
    }
    table.replaceChildren(t);
  }

  svg.addEventListener('pointermove', (e) => {
    hoverX = e.clientX - svg.getBoundingClientRect().left;
    showTip(hoverX);
  });
  svg.addEventListener('pointerleave', () => {
    hoverX = null;
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
  });

  return {
    update(samples, seconds) {
      windowSeconds = seconds;
      render(samples);
    },
    toggleTable(show) {
      table.hidden = !show;
      box.hidden = show;
      if (show) renderTable();
    },
  };
}

// Janela de tempo e pontos do gráfico a partir do histórico.

export const WINDOWS = [
  { key: 60, label: '1 min' },
  { key: 300, label: '5 min' },
  { key: 600, label: '10 min' },
];

/** Amostras dentro da janela (em segundos) terminando na última. */
export function windowed(samples, seconds) {
  if (!samples.length) return [];
  const end = samples.at(-1).t;
  return samples.filter((s) => s.t >= end - seconds * 1000);
}

/**
 * Reduz para no máximo `max` pontos mantendo o pico de cada grupo
 * (média esconderia o pico de CPU que você quer ver).
 */
export function downsample(points, max) {
  if (points.length <= max) return points;
  const size = points.length / max;
  const out = [];
  for (let i = 0; i < max; i++) {
    const group = points.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (!group.length) continue;
    out.push(group.reduce((best, p) => (p.v > best.v ? p : best)));
  }
  return out;
}

/** Junta histórico novo sem repetir amostras (pelo horário) e respeita o tamanho máximo. */
export function appendSample(history, sample, maxSize) {
  if (history.length && sample.t <= history.at(-1).t) return history;
  const next = [...history, sample];
  return next.length > maxSize ? next.slice(next.length - maxSize) : next;
}

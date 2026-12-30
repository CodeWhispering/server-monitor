// Formatação de números do painel (pt-BR).

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
const nf = (digits) => new Intl.NumberFormat('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 1536 → "1,5 KB" (base 1024, como o Windows e o Linux mostram memória) */
export function formatBytes(bytes, digits = 1) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${nf(unit === 0 ? 0 : digits).format(value)} ${UNITS[unit]}`;
}

export function formatRate(bytesPerSecond) {
  return bytesPerSecond === null || bytesPerSecond === undefined ? '—' : `${formatBytes(bytesPerSecond)}/s`;
}

/** 0.4567 → "45,7%" */
export function formatPercent(fraction, digits = 1) {
  if (!Number.isFinite(fraction)) return '—';
  return `${nf(digits).format(fraction * 100)}%`;
}

/** 93784 → "1 d 2 h 3 min" */
export function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d} d ${h} h ${m} min`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

export function formatClock(t) {
  return new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Escala "redonda" de bytes/s para o eixo: 1, 2 ou 5 × potência de 1024 ou de 10 dentro dela. */
export function niceMaxBytes(value) {
  if (!(value > 0)) return 1024;
  let unit = 1;
  while (value / unit >= 1024) unit *= 1024;
  const v = value / unit;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024].find((s) => s >= v);
  return step * unit;
}

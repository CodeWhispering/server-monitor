// Alertas por limite sustentado: "CPU acima de 85% por 30 s".
// Um pico isolado não dispara; o alerta só acende depois do tempo configurado.

export const DEFAULT_RULES = [
  { id: 'cpu', label: 'CPU', threshold: 0.85, seconds: 30, enabled: true },
  { id: 'memory', label: 'Memória', threshold: 0.9, seconds: 30, enabled: true },
  { id: 'disk', label: 'Disco', threshold: 0.9, seconds: 0, enabled: true },
];

/** Valor de uma regra numa amostra (no disco, o volume mais cheio). */
export function metricValue(sample, id) {
  if (id === 'cpu') return sample.cpu?.total ?? null;
  if (id === 'memory') return sample.memory?.percent ?? null;
  if (id === 'disk') return sample.disks?.length ? Math.max(...sample.disks.map((d) => d.percent)) : null;
  return null;
}

export function normalizeRules(raw) {
  return DEFAULT_RULES.map((def) => {
    const r = Array.isArray(raw) ? raw.find((x) => x?.id === def.id) : null;
    const threshold = Number(r?.threshold);
    const seconds = Number(r?.seconds);
    return {
      ...def,
      threshold: Number.isFinite(threshold) && threshold >= 0.1 && threshold <= 1 ? threshold : def.threshold,
      seconds: Number.isInteger(seconds) && seconds >= 0 && seconds <= 600 ? seconds : def.seconds,
      enabled: typeof r?.enabled === 'boolean' ? r.enabled : def.enabled,
    };
  });
}

/**
 * Avalia as regras no histórico (amostras em ordem de tempo).
 * @returns {{ id, label, value, threshold, since }[]} alertas ativos
 */
export function evaluateAlerts(samples, rules) {
  const active = [];
  if (!samples.length) return active;
  const last = samples.at(-1);
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const current = metricValue(last, rule.id);
    if (current === null || current < rule.threshold) continue;
    // anda para trás enquanto o valor continua acima do limite
    let since = last.t;
    for (let i = samples.length - 1; i >= 0; i--) {
      const v = metricValue(samples[i], rule.id);
      if (v === null || v < rule.threshold) break;
      since = samples[i].t;
    }
    if (last.t - since >= rule.seconds * 1000) active.push({ id: rule.id, label: rule.label, value: current, threshold: rule.threshold, since });
  }
  return active;
}

/** Alertas que acabaram de acender (para notificar uma vez só). */
export function newlyActive(previous, current) {
  const before = new Set(previous.map((a) => a.id));
  return current.filter((a) => !before.has(a.id));
}

/** Tom de um valor para a interface: ok, atenção (a 90% do limite) ou crítico. */
export function tone(value, threshold) {
  if (!Number.isFinite(value)) return 'ok';
  if (value >= threshold) return 'critical';
  if (value >= threshold * 0.9) return 'warning';
  return 'ok';
}

import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RULES, evaluateAlerts, metricValue, newlyActive, normalizeRules, tone } from '../src/lib/alerts.js';
import { formatBytes, formatPercent, formatRate, formatUptime, niceMaxBytes } from '../src/lib/format.js';
import { appendSample, downsample, windowed } from '../src/lib/series.js';
import { connectStream } from '../src/lib/stream.js';

const sample = (t, cpu, mem = 0.5, disks = [0.4]) => ({ t, cpu: { total: cpu, cores: [] }, memory: { percent: mem }, disks: disks.map((p) => ({ percent: p })) });

describe('formatação', () => {
  it('bytes, taxa, porcentagem e tempo ligado', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(16 * 1024 ** 3)).toBe('16,0 GB');
    expect(formatBytes(NaN)).toBe('—');
    expect(formatRate(2048)).toBe('2,0 KB/s');
    expect(formatRate(null)).toBe('—');
    expect(formatPercent(0.4567)).toBe('45,7%');
    expect(formatUptime(93784)).toBe('1 d 2 h 3 min');
    expect(formatUptime(125)).toBe('2 min');
  });

  it('teto redondo do eixo de rede', () => {
    expect(niceMaxBytes(0)).toBe(1024);
    expect(niceMaxBytes(700)).toBe(1024);
    expect(niceMaxBytes(3000)).toBe(5 * 1024);
    expect(niceMaxBytes(1.5 * 1024 ** 2)).toBe(2 * 1024 ** 2);
  });
});

describe('alertas', () => {
  const rules = normalizeRules([{ id: 'cpu', threshold: 0.8, seconds: 10 }]);

  it('só acende depois de passar o tempo acima do limite', () => {
    const base = [sample(0, 0.2), sample(5000, 0.9), sample(10000, 0.95)];
    expect(evaluateAlerts(base, rules).map((a) => a.id)).toEqual([]); // 5 s acima
    const longer = [...base, sample(15000, 0.9)];
    const [alert] = evaluateAlerts(longer, rules);
    expect(alert).toMatchObject({ id: 'cpu', since: 5000, value: 0.9 });
    // pico isolado no meio não conta
    expect(evaluateAlerts([sample(0, 0.9), sample(5000, 0.1), sample(15000, 0.9)], rules)).toEqual([]);
  });

  it('disco usa o volume mais cheio e dispara na hora (0 s)', () => {
    const [alert] = evaluateAlerts([sample(0, 0.1, 0.5, [0.3, 0.95])], normalizeRules(null));
    expect(alert).toMatchObject({ id: 'disk', value: 0.95 });
    expect(metricValue({ disks: [] }, 'disk')).toBeNull();
  });

  it('regras desligadas e valores inválidos', () => {
    expect(evaluateAlerts([sample(0, 0.1, 0.5, [0.99])], normalizeRules([{ id: 'disk', enabled: false }]))).toEqual([]);
    const r = normalizeRules([{ id: 'cpu', threshold: 5, seconds: -1, enabled: 'sim' }]);
    expect(r[0]).toEqual(DEFAULT_RULES[0]);
  });

  it('novos alertas e tom', () => {
    expect(newlyActive([{ id: 'cpu' }], [{ id: 'cpu' }, { id: 'memory' }])).toEqual([{ id: 'memory' }]);
    expect(tone(0.5, 0.85)).toBe('ok');
    expect(tone(0.8, 0.85)).toBe('warning');
    expect(tone(0.9, 0.85)).toBe('critical');
  });
});

describe('séries', () => {
  it('janela, redução mantendo picos e acréscimo sem repetir', () => {
    const list = Array.from({ length: 10 }, (_, i) => ({ t: i * 1000 }));
    expect(windowed(list, 3).map((s) => s.t)).toEqual([6000, 7000, 8000, 9000]);
    const points = [1, 9, 2, 3, 8, 1].map((v, i) => ({ t: i, v }));
    expect(downsample(points, 3).map((p) => p.v)).toEqual([9, 3, 8]);
    expect(appendSample([{ t: 1 }, { t: 2 }], { t: 2 }, 5)).toHaveLength(2);
    expect(appendSample([{ t: 1 }, { t: 2 }], { t: 3 }, 2).map((s) => s.t)).toEqual([2, 3]);
  });
});

describe('conexão', () => {
  it('traduz os estados do EventSource', () => {
    const instances = [];
    class FakeSource extends EventTarget {
      constructor(url) {
        super();
        this.url = url;
        this.readyState = 0;
        instances.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    const statuses = [];
    const samples = [];
    const conn = connectStream('/api/stream', { EventSourceImpl: FakeSource, onStatus: (s) => statuses.push(s), onSample: (s) => samples.push(s) });
    const src = instances[0];
    src.dispatchEvent(new Event('open'));
    src.dispatchEvent(Object.assign(new Event('sample'), { data: '{"t":1}' }));
    src.dispatchEvent(Object.assign(new Event('sample'), { data: 'não é json' }));
    src.dispatchEvent(new Event('error'));
    src.readyState = 2;
    src.dispatchEvent(new Event('error'));
    expect(samples).toEqual([{ t: 1 }]);
    expect(statuses).toEqual(['connecting', 'live', 'live', 'reconnecting', 'offline']);
    conn.close();
    expect(src.closed).toBe(true);
  });
});

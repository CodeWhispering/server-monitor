// Coleta de métricas reais da máquina, sem dependências.
// Os "parsers" são funções puras (testadas com saídas de exemplo de cada sistema);
// a coleta recebe as funções de leitura injetadas, para testar sem tocar no sistema.

import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';

// ------------------------------------------------------------------ CPU

/** Soma dos tempos de cada núcleo (de os.cpus()). */
export function cpuTimes(cpus) {
  return cpus.map(({ times }) => {
    const total = times.user + times.nice + times.sys + times.idle + times.irq;
    return { idle: times.idle, total };
  });
}

/** Uso entre duas leituras: total e por núcleo, de 0 a 1. */
export function cpuUsage(previous, current) {
  const cores = current.map((c, i) => {
    const p = previous[i] ?? { idle: 0, total: 0 };
    const total = c.total - p.total;
    const idle = c.idle - p.idle;
    return total > 0 ? Math.min(1, Math.max(0, 1 - idle / total)) : 0;
  });
  const total = current.reduce((sum, c, i) => sum + (c.total - (previous[i]?.total ?? 0)), 0);
  const idle = current.reduce((sum, c, i) => sum + (c.idle - (previous[i]?.idle ?? 0)), 0);
  return { total: total > 0 ? Math.min(1, Math.max(0, 1 - idle / total)) : 0, cores };
}

// ------------------------------------------------------------------ rede

/** Linux: /proc/net/dev → bytes recebidos/enviados somando as interfaces (sem a loopback). */
export function parseProcNetDev(text) {
  let rx = 0;
  let tx = 0;
  let found = false;
  for (const line of String(text).split('\n').slice(2)) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(line);
    if (!m || m[1].trim() === 'lo') continue;
    const cols = m[2].trim().split(/\s+/).map(Number);
    if (cols.length < 9 || cols.some(Number.isNaN)) continue;
    rx += cols[0];
    tx += cols[8];
    found = true;
  }
  return found ? { rx, tx } : null;
}

/** Windows: `netstat -e` → linha "Bytes  <recebidos>  <enviados>" (o rótulo é "Bytes" também em português). */
export function parseNetstatE(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*Bytes\s+(\d+)\s+(\d+)\s*$/i.exec(line);
    if (m) return { rx: Number(m[1]), tx: Number(m[2]) };
  }
  return null;
}

/** macOS: `netstat -ib` → soma Ibytes/Obytes das linhas <Link#> (uma por interface), sem lo0. */
export function parseNetstatIb(text) {
  const lines = String(text).split('\n');
  const header = lines[0]?.trim().split(/\s+/) ?? [];
  const iIn = header.indexOf('Ibytes');
  const iOut = header.indexOf('Obytes');
  if (iIn === -1 || iOut === -1) return null;
  let rx = 0;
  let tx = 0;
  let found = false;
  for (const line of lines.slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (!cols[2]?.startsWith('<Link#') || cols[0].startsWith('lo')) continue;
    // sem endereço MAC a linha tem uma coluna a menos
    const shift = cols.length === header.length ? 0 : header.length - cols.length;
    const inBytes = Number(cols[iIn - shift]);
    const outBytes = Number(cols[iOut - shift]);
    if (Number.isFinite(inBytes) && Number.isFinite(outBytes)) {
      rx += inBytes;
      tx += outBytes;
      found = true;
    }
  }
  return found ? { rx, tx } : null;
}

/** Taxa em bytes/s entre duas leituras (null se o contador voltou, ex.: interface reiniciada). */
export function networkRate(previous, current, seconds) {
  if (!previous || !current || seconds <= 0) return null;
  const rx = (current.rx - previous.rx) / seconds;
  const tx = (current.tx - previous.tx) / seconds;
  return rx < 0 || tx < 0 ? null : { rx, tx };
}

// ------------------------------------------------------------------ processos

/** "1-02:03:04", "02:03:04", "03:04", "0:01.23" (macOS) → segundos */
export function parseCpuTime(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(text).trim());
  if (!m) return null;
  const [, d = 0, h = 0, min, s] = m;
  return Number(d) * 86400 + Number(h) * 3600 + Number(min) * 60 + Number(s);
}

/** Linux/macOS: `ps -axo pid=,rss=,time=,comm=` (rss em KiB). */
export function parsePs(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const cpuSeconds = parseCpuTime(m[3]);
    if (cpuSeconds === null) continue;
    const name = m[4].split('/').pop();
    out.push({ pid: Number(m[1]), name, memory: Number(m[2]) * 1024, cpuSeconds });
  }
  return out;
}

/** CSV simples (aspas duplas), usado na saída do PowerShell. */
function csvRow(line) {
  const out = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(field);
      field = '';
    } else field += ch;
  }
  out.push(field);
  return out;
}

/** Windows: Get-Process | Select Id,ProcessName,CPU,WorkingSet64 | ConvertTo-Csv (CPU em segundos). */
export function parsePowerShellCsv(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = csvRow(lines[0]);
  const col = (name) => header.indexOf(name);
  const [iId, iName, iCpu, iMem] = [col('Id'), col('ProcessName'), col('CPU'), col('WorkingSet64')];
  if (iId === -1 || iName === -1) return [];
  return lines.slice(1).map((line) => {
    const c = csvRow(line);
    // o separador decimal do CPU segue o idioma do Windows ("1,5" em pt-BR)
    const cpu = Number(String(c[iCpu] ?? '').replace(',', '.'));
    return { pid: Number(c[iId]), name: c[iName], memory: Number(c[iMem]) || 0, cpuSeconds: Number.isFinite(cpu) ? cpu : 0 };
  }).filter((p) => Number.isInteger(p.pid) && p.pid > 0);
}

/**
 * Uso de CPU de cada processo entre duas leituras (fração da máquina inteira,
 * como no Gerenciador de Tarefas). Processo novo entra com 0 até a próxima leitura.
 */
export function processUsage(previous, current, seconds, cores) {
  const before = new Map((previous ?? []).map((p) => [p.pid, p.cpuSeconds]));
  return current.map((p) => {
    const prev = before.get(p.pid);
    const delta = prev === undefined ? 0 : Math.max(0, p.cpuSeconds - prev);
    return { pid: p.pid, name: p.name, memory: p.memory, cpu: seconds > 0 ? Math.min(1, delta / seconds / cores) : 0 };
  });
}

export function topProcesses(list, limit = 15) {
  return [...list].sort((a, b) => b.cpu - a.cpu || b.memory - a.memory).slice(0, limit);
}

// ------------------------------------------------------------------ leitura do sistema

function run(command, args, timeout = 5000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

export function defaultDiskPaths(platform = process.platform) {
  return platform === 'win32' ? ['C:\\'] : ['/'];
}

/** Funções que leem o sistema de verdade, conforme a plataforma. */
export function systemReaders(platform = process.platform) {
  return {
    cpus: () => os.cpus(),
    memory: () => ({ total: os.totalmem(), free: os.freemem() }),
    loadavg: () => (platform === 'win32' ? null : os.loadavg()),
    uptime: () => os.uptime(),
    async disk(path) {
      const s = await statfs(path);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      return { path, total, used: total - free, free };
    },
    async network() {
      if (platform === 'linux') return parseProcNetDev(await readFile('/proc/net/dev', 'utf8'));
      if (platform === 'win32') return parseNetstatE(await run('netstat', ['-e']));
      if (platform === 'darwin') return parseNetstatIb(await run('netstat', ['-ib']));
      return null;
    },
    async processes() {
      if (platform === 'win32') {
        const script = 'Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64 | ConvertTo-Csv -NoTypeInformation';
        return parsePowerShellCsv(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 8000));
      }
      return parsePs(await run('ps', ['-axo', 'pid=,rss=,time=,comm=']));
    },
  };
}

export function systemInfo() {
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    platform: process.platform,
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.replace(/\s+/g, ' ').trim() ?? 'desconhecido',
    cores: cpus.length,
    memoryTotal: os.totalmem(),
    node: process.version,
  };
}

// ------------------------------------------------------------------ amostrador

/**
 * Lê tudo a cada chamada de sample() e guarda um histórico circular.
 * Falha em uma fonte (ex.: netstat ausente) não derruba as outras: ela vem como null.
 */
export function createSampler({ readers = systemReaders(), diskPaths = defaultDiskPaths(), historySize = 600, now = () => Date.now() } = {}) {
  let lastCpu = cpuTimes(readers.cpus());
  let lastNet = null;
  let lastAt = now();
  let lastProcs = null;
  let lastProcsAt = 0;
  const history = [];

  async function safe(fn, fallback = null) {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  }

  return {
    async sample() {
      const t = now();
      const seconds = (t - lastAt) / 1000;
      const cpuNow = cpuTimes(readers.cpus());
      const cpu = cpuUsage(lastCpu, cpuNow);
      lastCpu = cpuNow;

      const mem = readers.memory();
      const disks = (await Promise.all(diskPaths.map((p) => safe(() => readers.disk(p))))).filter(Boolean);
      const net = await safe(() => readers.network());
      const network = networkRate(lastNet, net, seconds);
      lastNet = net ?? lastNet;
      lastAt = t;

      const sample = {
        t,
        cpu: { total: cpu.total, cores: cpu.cores },
        memory: { total: mem.total, used: mem.total - mem.free, percent: mem.total ? (mem.total - mem.free) / mem.total : 0 },
        disks: disks.map((d) => ({ ...d, percent: d.total ? d.used / d.total : 0 })),
        network,
        load: readers.loadavg(),
        uptime: readers.uptime(),
      };
      history.push(sample);
      if (history.length > historySize) history.shift();
      return sample;
    },

    history(limit = historySize) {
      return history.slice(-limit);
    },

    /** Processos com uso de CPU desde a leitura anterior. */
    async processes(limit = 15) {
      const list = await readers.processes();
      const t = now();
      const warmingUp = lastProcs === null; // a primeira leitura ainda não tem com o que comparar
      const usage = processUsage(lastProcs, list, lastProcs ? (t - lastProcsAt) / 1000 : 0, readers.cpus().length);
      lastProcs = list;
      lastProcsAt = t;
      return { at: t, total: list.length, processes: topProcesses(usage, limit), warmingUp };
    },
  };
}

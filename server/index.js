/**
 * Inicia o monitor. Variáveis de ambiente (veja .env.example):
 *   PORT, HOST, INTERVAL_MS, DISK_PATHS, MONITOR_TOKEN, SERVE_STATIC
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMonitorServer } from './app.js';
import { createSampler, defaultDiskPaths, systemInfo } from './metrics.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// .env simples (CHAVE=valor), sem dependências; variáveis já definidas têm prioridade
const envFile = resolve(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const port = Number(process.env.PORT || 3002);
const host = process.env.HOST || '127.0.0.1';
const intervalMs = Math.max(500, Number(process.env.INTERVAL_MS) || 1000);
// Windows usa ":" nos caminhos, então a lista é separada por ";"
const diskPaths = process.env.DISK_PATHS ? process.env.DISK_PATHS.split(';').map((s) => s.trim()).filter(Boolean) : defaultDiskPaths();
const token = process.env.MONITOR_TOKEN ?? '';
const staticDir = process.env.SERVE_STATIC === 'false' ? null : resolve(root, 'dist');

const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
if (!loopback && !token) {
  console.warn('ATENÇÃO: o monitor está aberto na rede sem MONITOR_TOKEN. Qualquer pessoa na rede verá os dados desta máquina.');
}

const { server } = createMonitorServer({
  sampler: createSampler({ diskPaths, historySize: Math.round(600000 / intervalMs) }),
  info: systemInfo(),
  intervalMs,
  token,
  staticDir: staticDir && existsSync(staticDir) ? staticDir : null,
});

server.listen(port, host, () => {
  console.log(`Monitor em http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`Discos: ${diskPaths.join(', ')} · intervalo ${intervalMs} ms${token ? ' · com token' : ''}`);
  if (staticDir && !existsSync(staticDir)) console.log('Painel não compilado: rode "npm run build" ou use "npm run dev".');
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));

// Servidor HTTP sem dependências: API JSON, fluxo de métricas por Server-Sent Events
// e os arquivos do painel. Por padrão só escuta em 127.0.0.1 (informações da máquina
// não devem ficar expostas na rede); com MONITOR_TOKEN, exige o token em toda a API.

import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, relative, isAbsolute } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};

/** Compara tokens em tempo constante. */
export function tokenMatches(expected, given) {
  if (!expected) return true;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(given ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function tokenFrom(req, url) {
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  // EventSource não envia cabeçalhos: o fluxo aceita ?token=
  return url.searchParams.get('token');
}

/** Formata um evento SSE (dados em JSON numa linha). */
export function sseEvent(event, data, id) {
  return `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./metrics.js').createSampler>} options.sampler
 * @param {object} options.info           dados fixos da máquina (systemInfo())
 * @param {number} [options.intervalMs]
 * @param {string} [options.token]
 * @param {string|null} [options.staticDir]
 */
export function createMonitorServer({ sampler, info, intervalMs = 1000, token = '', staticDir = null, heartbeatMs = 15000 }) {
  const clients = new Set();
  let seq = 0;
  let processCache = null;
  let processPromise = null;

  async function tick() {
    try {
      const sample = await sampler.sample();
      seq++;
      const chunk = sseEvent('sample', sample, seq);
      for (const res of clients) res.write(chunk);
    } catch (error) {
      console.error('Falha ao ler métricas:', error.message);
    }
  }
  const timer = setInterval(tick, intervalMs);
  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n');
  }, heartbeatMs);
  tick();

  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(JSON.stringify(body));
  }

  async function processes() {
    // Ler processos custa caro (no Windows abre o PowerShell): uma leitura por vez, guardada por 2 s.
    if (processCache && Date.now() - processCache.at < 2000) return processCache;
    processPromise ??= sampler.processes().finally(() => (processPromise = null));
    processCache = await processPromise;
    return processCache;
  }

  async function serveStatic(req, res, pathname) {
    if (!staticDir || req.method !== 'GET') return false;
    const decoded = decodeURIComponent(pathname);
    let file = join(staticDir, normalize(decoded === '/' ? '/index.html' : decoded));
    const rel = relative(staticDir, file);
    if (rel.startsWith('..') || isAbsolute(rel)) return false; // bloqueia path traversal
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': file.includes(`${join('assets', '')}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...SECURITY_HEADERS,
      });
      res.end(body);
      return true;
    } catch {
      return false;
    }
  }

  const server = createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return json(res, 400, { error: 'URL inválida' });
    }
    const { pathname } = url;

    if (pathname.startsWith('/api/')) {
      if (req.method !== 'GET') return json(res, 405, { error: 'Método não permitido' });
      if (!tokenMatches(token, tokenFrom(req, url))) return json(res, 401, { error: 'Token inválido ou ausente' });

      if (pathname === '/api/info') return json(res, 200, { ...info, intervalMs, authRequired: Boolean(token) });
      if (pathname === '/api/history') {
        const limit = Math.min(600, Math.max(1, Number(url.searchParams.get('limit')) || 300));
        return json(res, 200, { samples: sampler.history(limit) });
      }
      if (pathname === '/api/processes') {
        try {
          return json(res, 200, await processes());
        } catch (error) {
          return json(res, 503, { error: 'Não foi possível listar os processos neste sistema.', detail: error.message });
        }
      }
      if (pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...SECURITY_HEADERS,
        });
        res.write(`retry: 3000\n\n`);
        const last = sampler.history(1)[0];
        if (last) res.write(sseEvent('sample', last, seq));
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return undefined;
      }
      return json(res, 404, { error: 'Rota não encontrada' });
    }

    if (await serveStatic(req, res, pathname)) return undefined;
    // painel é uma página só: qualquer outra rota cai no index
    if (staticDir && req.method === 'GET' && !extname(pathname) && (await serveStatic(req, res, '/'))) return undefined;
    json(res, 404, { error: 'Não encontrado' });
  });

  // Fluxos SSE nunca terminam sozinhos: ao fechar o servidor, encerra-os antes,
  // senão server.close() ficaria esperando para sempre.
  const close = server.close.bind(server);
  server.close = (callback) => {
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const res of clients) res.end();
    clients.clear();
    close(callback);
    server.closeIdleConnections?.();
    return server;
  };

  return { server, clients: () => clients.size, tick };
}

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitorServer, sseEvent, tokenMatches } from '../server/app.js';
import { createSampler, systemReaders, systemInfo } from '../server/metrics.js';

let server;
afterEach(() => new Promise((r) => (server ? server.close(r) : r())));

async function start(options = {}) {
  const created = createMonitorServer({ sampler: createSampler({ readers: systemReaders() }), info: systemInfo(), intervalMs: 100, ...options });
  server = created.server;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

describe('servidor (métricas reais desta máquina)', () => {
  it('info, histórico e processos', async () => {
    const base = await start();
    const info = await (await fetch(`${base}/api/info`)).json();
    expect(info).toMatchObject({ cores: expect.any(Number), intervalMs: 100, authRequired: false });
    expect(info.cores).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 350));
    const { samples } = await (await fetch(`${base}/api/history?limit=2`)).json();
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.length).toBeLessThanOrEqual(2);
    const s = samples.at(-1);
    expect(s.cpu.total).toBeGreaterThanOrEqual(0);
    expect(s.cpu.total).toBeLessThanOrEqual(1);
    expect(s.memory.total).toBeGreaterThan(0);
    expect(s.disks[0].total).toBeGreaterThan(0);

    const procs = await (await fetch(`${base}/api/processes`)).json();
    expect(procs.total).toBeGreaterThan(0);
    expect(procs.processes[0]).toMatchObject({ pid: expect.any(Number), name: expect.any(String) });
  });

  it('fluxo SSE envia amostras', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/stream`);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body.getReader();
    let text = '';
    while (!text.includes('event: sample')) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('retry: 3000');
    const data = JSON.parse(/data: (.*)\n/.exec(text)[1]);
    expect(data.cpu).toBeDefined();
    await reader.cancel();
  });

  it('com token: exige Bearer ou ?token=', async () => {
    const base = await start({ token: 'segredo-de-teste' });
    expect((await fetch(`${base}/api/info`)).status).toBe(401);
    expect((await fetch(`${base}/api/info`, { headers: { Authorization: 'Bearer errado' } })).status).toBe(401);
    expect((await fetch(`${base}/api/info`, { headers: { Authorization: 'Bearer segredo-de-teste' } })).status).toBe(200);
    const stream = await fetch(`${base}/api/stream?token=segredo-de-teste`);
    expect(stream.status).toBe(200);
    await stream.body.cancel();
  });

  it('rotas, métodos e arquivos estáticos sem path traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'monitor-'));
    await mkdir(join(dir, 'assets'));
    await writeFile(join(dir, 'index.html'), '<h1>painel</h1>');
    await writeFile(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const base = await start({ staticDir: dir });
    expect((await fetch(`${base}/api/nada`)).status).toBe(404);
    expect((await fetch(`${base}/api/info`, { method: 'POST' })).status).toBe(405);
    const page = await fetch(`${base}/`);
    expect(await page.text()).toBe('<h1>painel</h1>');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    const asset = await fetch(`${base}/assets/app.js`);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    // tentativa de sair da pasta: nunca entrega o arquivo de fora (cai no index da página)
    const escape = await (await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`)).text();
    expect(escape).not.toContain('root:');
    expect((await fetch(`${base}/..%2f..%2fpackage.json`)).status).toBe(404);
    expect(await (await fetch(`${base}/qualquer-rota`)).text()).toBe('<h1>painel</h1>');
  });

  it('auxiliares', () => {
    expect(tokenMatches('', 'qualquer')).toBe(true);
    expect(tokenMatches('abc', 'abd')).toBe(false);
    expect(tokenMatches('abc', null)).toBe(false);
    expect(sseEvent('sample', { a: 1 }, 7)).toBe('id: 7\nevent: sample\ndata: {"a":1}\n\n');
  });
});

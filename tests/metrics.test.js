import { describe, expect, it } from 'vitest';
import {
  cpuTimes,
  cpuUsage,
  createSampler,
  defaultDiskPaths,
  networkRate,
  parseCpuTime,
  parseNetstatE,
  parseNetstatIb,
  parseProcNetDev,
  parsePowerShellCsv,
  parsePs,
  processUsage,
  topProcesses,
} from '../server/metrics.js';

const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });

describe('CPU', () => {
  it('uso entre leituras, total e por núcleo', () => {
    const a = cpuTimes([core(100, 900), core(100, 900)]);
    const b = cpuTimes([core(200, 1000), core(100, 1100)]); // núcleo 1: 50%; núcleo 2: 0%
    const u = cpuUsage(a, b);
    expect(u.cores).toEqual([0.5, 0]);
    expect(u.total).toBeCloseTo(0.25);
    expect(cpuUsage(b, b).total).toBe(0); // sem tempo passado
  });
});

describe('rede', () => {
  it('Linux /proc/net/dev sem a loopback', () => {
    const text = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 5636141    4496    0    0    0     0          0         0  5636141    4496    0    0    0     0       0          0
  eth0: 1000    10    0    0    0     0          0         0  2000    20    0    0    0     0       0          0
 wlan0: 500    5    0    0    0     0          0         0  250    2    0    0    0     0       0          0`;
    expect(parseProcNetDev(text)).toEqual({ rx: 1500, tx: 2250 });
    expect(parseProcNetDev('nada')).toBeNull();
  });

  it('Windows netstat -e (inglês e português)', () => {
    const en = `Interface Statistics

                           Received            Sent

Bytes                    1234567890        987654321
Unicast packets             1234567           765432`;
    expect(parseNetstatE(en)).toEqual({ rx: 1234567890, tx: 987654321 });
    const pt = `Estatísticas da interface\r\n\r\n                           Recebidos            Enviados\r\n\r\nBytes                      5000            7000\r\nPacotes unicast                10               20\r\n`;
    expect(parseNetstatE(pt)).toEqual({ rx: 5000, tx: 7000 });
    expect(parseNetstatE('')).toBeNull();
  });

  it('macOS netstat -ib', () => {
    const text = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                        1000     0     500000     1000     0     500000     0
en0        1500  <Link#6>    a1:b2:c3:d4:e5:f6   2000     0    3000000     1500     0    1000000     0
en0        1500  192.168.1     192.168.1.10      2000     -    3000000     1500     -    1000000     -
utun0      1380  <Link#12>                         10     0       1000       12     0       2000     0`;
    expect(parseNetstatIb(text)).toEqual({ rx: 3001000, tx: 1002000 });
  });

  it('taxa por segundo e contador que voltou', () => {
    expect(networkRate({ rx: 1000, tx: 0 }, { rx: 3000, tx: 500 }, 2)).toEqual({ rx: 1000, tx: 250 });
    expect(networkRate({ rx: 1000, tx: 0 }, { rx: 10, tx: 500 }, 2)).toBeNull();
    expect(networkRate(null, { rx: 1, tx: 1 }, 1)).toBeNull();
  });
});

describe('processos', () => {
  it('tempo de CPU nos formatos do ps', () => {
    expect(parseCpuTime('00:01:05')).toBe(65);
    expect(parseCpuTime('1-02:03:04')).toBe(93784);
    expect(parseCpuTime('03:04')).toBe(184);
    expect(parseCpuTime('0:01.23')).toBeCloseTo(1.23);
    expect(parseCpuTime('abc')).toBeNull();
  });

  it('ps do Linux/macOS', () => {
    const text = `    1  6288 00:00:01 /sbin/init
  135 185912 00:02:10 node
  200  1024 0:00.50 /Applications/Some App.app/Contents/MacOS/Some App
  bad line`;
    expect(parsePs(text)).toEqual([
      { pid: 1, name: 'init', memory: 6288 * 1024, cpuSeconds: 1 },
      { pid: 135, name: 'node', memory: 185912 * 1024, cpuSeconds: 130 },
      { pid: 200, name: 'Some App', memory: 1024 * 1024, cpuSeconds: 0.5 },
    ]);
  });

  it('PowerShell do Windows (CSV, vírgula decimal em pt-BR, CPU vazio)', () => {
    const text = `"Id","ProcessName","CPU","WorkingSet64"\r\n"4","System","1234,5","151552"\r\n"9876","chrome","12.25","350000000"\r\n"12","Idle","","8192"\r\n`;
    expect(parsePowerShellCsv(text)).toEqual([
      { pid: 4, name: 'System', memory: 151552, cpuSeconds: 1234.5 },
      { pid: 9876, name: 'chrome', memory: 350000000, cpuSeconds: 12.25 },
      { pid: 12, name: 'Idle', memory: 8192, cpuSeconds: 0 },
    ]);
    expect(parsePowerShellCsv('')).toEqual([]);
  });

  it('uso de CPU por processo como fração da máquina', () => {
    const before = [{ pid: 1, name: 'a', memory: 10, cpuSeconds: 10 }];
    const after = [
      { pid: 1, name: 'a', memory: 10, cpuSeconds: 12 },
      { pid: 2, name: 'novo', memory: 99, cpuSeconds: 5 },
    ];
    const usage = processUsage(before, after, 2, 4); // 2 s de CPU em 2 s, máquina de 4 núcleos = 25%
    expect(usage).toEqual([
      { pid: 1, name: 'a', memory: 10, cpu: 0.25 },
      { pid: 2, name: 'novo', memory: 99, cpu: 0 },
    ]);
    expect(topProcesses(usage, 1)[0].pid).toBe(1);
    expect(topProcesses([{ cpu: 0, memory: 1 }, { cpu: 0, memory: 5 }])[0].memory).toBe(5);
  });
});

describe('amostrador', () => {
  function fakeReaders() {
    let tick = 0;
    return {
      cpus: () => [core(100 + tick * 50, 900 + tick * 50)],
      memory: () => ({ total: 1000, free: 250 }),
      loadavg: () => [1, 0.5, 0.25],
      uptime: () => 3600,
      disk: async (path) => {
        if (path === '/quebrado') throw new Error('ENOENT');
        return { path, total: 100, used: 40, free: 60 };
      },
      network: async () => ({ rx: 1000 * tick, tx: 500 * tick++ }),
      processes: async () => [{ pid: 1, name: 'x', memory: 1, cpuSeconds: tick }],
    };
  }

  it('lê tudo, tolera falhas e guarda histórico limitado', async () => {
    let now = 0;
    const sampler = createSampler({ readers: fakeReaders(), diskPaths: ['/', '/quebrado'], historySize: 2, now: () => (now += 1000) });
    const first = await sampler.sample();
    expect(first.network).toBeNull(); // primeira leitura não tem taxa
    expect(first.memory).toEqual({ total: 1000, used: 750, percent: 0.75 });
    expect(first.disks).toEqual([{ path: '/', total: 100, used: 40, free: 60, percent: 0.4 }]);
    const second = await sampler.sample();
    expect(second.network).toEqual({ rx: 1000, tx: 500 });
    expect(second.cpu.total).toBeCloseTo(0.5);
    await sampler.sample();
    expect(sampler.history()).toHaveLength(2);
    const p1 = await sampler.processes();
    expect(p1.warmingUp).toBe(true);
    const p2 = await sampler.processes();
    expect(p2.warmingUp).toBe(false);
  });

  it('disco padrão por sistema', () => {
    expect(defaultDiskPaths('win32')).toEqual(['C:\\']);
    expect(defaultDiskPaths('linux')).toEqual(['/']);
  });
});

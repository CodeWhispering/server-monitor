![Vigia — monitor de servidor em tempo real](.github/banner.png)

# Vigia — monitor de servidor em tempo real

[![Testes](https://github.com/CodeWhispering/server-monitor/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/server-monitor/actions/workflows/testes.yml)

Monitor de servidor com **métricas reais da máquina**: CPU (total e por núcleo), memória, disco, rede e os processos que mais consomem, enviados ao painel a cada segundo por **Server-Sent Events**. Tem alertas por limite sustentado, histórico de 10 minutos e funciona no **Windows, Linux e macOS**. O servidor é Node.js puro, **sem dependências de produção**.

![Painel com carga de CPU real e alerta aceso](screenshots/desktop.png)

## O problema

Para saber se um servidor pequeno (uma VPS, o PC que roda o sistema da loja, uma máquina de testes) está sofrendo, normalmente é preciso abrir o Gerenciador de Tarefas ou o `htop` dentro dele. Este projeto mostra isso no navegador, ao vivo, com histórico e alertas, sem instalar agente nem banco de dados.

## Funcionalidades

### Coleta (servidor)
- **CPU** pela diferença dos tempos de cada núcleo (`os.cpus()`), total e por núcleo
- **Memória** usada/total e **discos** via `fs.statfs` (vários volumes: `C:\;D:\` ou `/;/home`)
- **Rede** em bytes/s: `/proc/net/dev` no Linux, `netstat -e` no Windows (o rótulo "Bytes" é igual em português) e `netstat -ib` no macOS; contador que reinicia não gera pico falso
- **Processos** com uso de CPU calculado entre duas leituras, como no Gerenciador de Tarefas: `ps` no Linux/macOS e PowerShell `Get-Process` no Windows (entende a vírgula decimal do Windows em português). A leitura é cara, então é feita uma por vez e guardada por 2 s
- Uma fonte com problema (ex.: `netstat` ausente) não derruba as outras: ela aparece como indisponível
- Histórico circular de 10 minutos no servidor: quem abre o painel já vê o passado recente

### Painel
- Fluxo ao vivo por **SSE** com reconexão automática e estado visível (ao vivo, reconectando, desconectado, pausado); um vigia avisa se o servidor parar de mandar sem fechar a conexão
- Cartões de CPU, memória, disco e rede com **aviso de limite com ícone e texto** (nunca só cor)
- Gráficos de CPU, memória e rede (1, 5 ou 10 min), com mira e dica por horário e **"Ver valores"** em tabela; a redução de pontos mantém os picos, que é o que interessa num monitor
- Uso por núcleo, carga média (Linux/macOS) e tempo ligado
- **Alertas por limite sustentado** ("CPU acima de 85% por 30 s"): um pico isolado não dispara. Regras editáveis, salvas no navegador, com **notificação do sistema** opcional
- Pausar congela a tela sem perder dados; os processos só atualizam com a aba visível

### Segurança
- Escuta só em **127.0.0.1** por padrão: informações da máquina não ficam expostas na rede
- Com `MONITOR_TOKEN`, toda a API exige o token (comparação em tempo constante). Como o `EventSource` não envia cabeçalhos, o fluxo aceita `?token=`; o painel tira o token da barra de endereço e o guarda só na sessão
- Aviso no terminal se o servidor for aberto na rede sem token
- Cabeçalhos de segurança (CSP, `nosniff`, `frame-ancestors 'none'`), só `GET` e proteção contra *path traversal* nos arquivos estáticos

## Tecnologias

- **Node.js** (`http`, `os`, `fs`, `child_process`) sem dependências de produção
- **Server-Sent Events** para o fluxo ao vivo
- Painel em **JavaScript (ES Modules)** com gráficos SVG próprios, **Vite**
- **Vitest** (com o servidor real em porta aleatória)
- Fontes **Inter Tight** e **JetBrains Mono** pelo `@fontsource` (OFL)

## Estrutura

```
server-monitor/
├── server/
│   ├── metrics.js     # Leitores por sistema, parsers puros e o amostrador
│   ├── app.js         # API, SSE, token e arquivos estáticos
│   └── index.js       # Configuração por variáveis de ambiente
├── src/
│   ├── main.js        # Painel
│   ├── chart.js       # Gráfico de linha SVG ao vivo
│   └── lib/           # Formatação, alertas, séries e conexão SSE
├── scripts/dev.js     # Sobe servidor + Vite juntos (Windows incluso)
└── tests/
```

## Instalação e execução

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto.

Requisitos: **Node.js 20+** e npm.

```bash
git clone https://github.com/CodeWhispering/server-monitor.git
cd server-monitor
npm install
```

```bash
npm run dev     # servidor de métricas (3002) + painel com recarga (http://localhost:5173)
```

Para usar como monitor de verdade:

```bash
npm run build
npm start       # painel e API em http://127.0.0.1:3002
```

### Configuração (`.env`)

```bash
# Windows (PowerShell)
Copy-Item .env.example .env
# Linux/macOS
cp .env.example .env
```

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3002` | Porta do servidor |
| `HOST` | `127.0.0.1` | `0.0.0.0` para acessar de outra máquina (use junto com o token) |
| `INTERVAL_MS` | `1000` | Intervalo entre leituras (mínimo 500) |
| `DISK_PATHS` | `C:\` ou `/` | Volumes separados por `;` |
| `MONITOR_TOKEN` | vazio | Token exigido pela API; abra `http://servidor:3002/?token=...` na primeira vez |

## Testes

```bash
npm test
```

- **Parsers** com saídas de exemplo de cada sistema: `/proc/net/dev`, `netstat -e` em inglês e português, `netstat -ib` do macOS, `ps` com os formatos de tempo do Linux e do macOS, CSV do PowerShell com vírgula decimal
- **Cálculos**: CPU total e por núcleo, taxa de rede com contador que voltou, CPU por processo como fração da máquina
- **Amostrador** com leitores falsos: falha de uma fonte, histórico limitado, primeira leitura de processos
- **Servidor real nesta máquina**: info, histórico, processos, fluxo SSE, token (Bearer e `?token=`), métodos, rotas e *path traversal*
- **Painel**: formatação, alertas sustentados (pico isolado não dispara), regras inválidas, redução que mantém picos e os estados da conexão

O teste de interface no Chrome sobe o servidor com as métricas reais, **gera carga de CPU de verdade** para o gráfico subir e o alerta acender, confere os processos (os de carga aparecem no topo), pausa e retoma, e no fim derruba o servidor para ver o painel avisar a desconexão.

## Capturas de tela

| Mobile | Mobile: tela inteira |
|---|---|
| ![Mobile](screenshots/mobile.png) | ![Mobile completo](screenshots/mobile-full.png) |

## Projetos relacionados

Três monitores que olham para coisas diferentes:

- **#18 Monitor de servidores (este):** a máquina: CPU, memória, disco, rede e processos do servidor, ao vivo.
- [#45 Monitor de disponibilidade de sites](https://github.com/CodeWhispering/uptime-monitor): o site visto de fora: disponibilidade, incidentes confirmados e página de status pública.
- [#95 Métricas de aplicações em tempo real](https://github.com/CodeWhispering/realtime-metrics-dashboard): a aplicação por dentro: métricas enviadas pelo código, percentis de tempo e alertas.

## Licença

MIT. As fontes Inter Tight e JetBrains Mono são distribuídas sob a SIL Open Font License 1.1.

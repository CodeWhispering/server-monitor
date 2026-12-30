// Conexão com o fluxo de métricas (Server-Sent Events) e o estado dela.
// O EventSource já reconecta sozinho; aqui só traduzimos os estados para a tela.

/**
 * @param {string} url
 * @param {{ onSample: (s: object) => void, onStatus: (status: 'connecting'|'live'|'reconnecting'|'offline') => void,
 *   EventSourceImpl?: typeof EventSource }} handlers
 */
export function connectStream(url, { onSample, onStatus, EventSourceImpl = globalThis.EventSource }) {
  let source = null;
  let closed = false;
  let lastMessage = 0;
  let watchdog;

  function open() {
    onStatus('connecting');
    source = new EventSourceImpl(url);
    source.addEventListener('open', () => onStatus('live'));
    source.addEventListener('sample', (e) => {
      lastMessage = Date.now();
      try {
        onSample(JSON.parse(e.data));
        onStatus('live');
      } catch {
        /* evento malformado: ignora */
      }
    });
    source.addEventListener('error', () => {
      if (closed) return;
      // CLOSED = o navegador desistiu (ex.: 401); CONNECTING = vai tentar de novo
      onStatus(source.readyState === 2 ? 'offline' : 'reconnecting');
    });
  }

  open();
  // se o servidor parar de mandar sem fechar a conexão, avisa
  watchdog = setInterval(() => {
    if (!closed && lastMessage && Date.now() - lastMessage > 10000) onStatus('reconnecting');
  }, 5000);

  return {
    close() {
      closed = true;
      clearInterval(watchdog);
      source?.close();
    },
    reopen() {
      source?.close();
      lastMessage = 0;
      open();
    },
  };
}

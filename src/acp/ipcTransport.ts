import type { Msg, Transport } from './client.ts';
import { desktop } from '../ui/desktop.ts';

/** A transport that talks to an agent started by the main process (see electron/main.cjs, acp:*). */
export function ipcTransport(id: string): Transport {
  let onMsg: (m: Msg) => void = () => {};
  let onClose: (reason: string) => void = () => {};
  const off = desktop?.onAcp((kind, p) => {
    if (p.id !== id) return;
    if (kind === 'message' && p.msg) onMsg(p.msg);
    else if (kind === 'exit') onClose(p.error ?? (p.signal ? `The agent was stopped (${p.signal})` : `The agent stopped (exit code ${p.code})`));
  });
  return {
    send: (m) => {
      void desktop?.acpSend(id, m).then((r) => r.error && onClose(r.error));
    },
    onMessage: (cb) => (onMsg = cb),
    onClose: (cb) => (onClose = cb),
    close: () => {
      off?.();
      void desktop?.acpStop(id);
    },
  };
}
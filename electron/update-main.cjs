'use strict';

const { createUpdater } = require('./update.cjs');

/**
 * The Electron side of the updates: the menu entries, the messages of a check by hand, the question about
 * unsaved work and the calls of the interface. `updater` options (keys, sources, kind, ...) go to `createUpdater`.
 *
 * - `window()`: the window or null; `t(key, vars)`: the texts of `i18n.cjs`; `unsaved()`: the name of what is not saved, or null
 */
function registerUpdates({ ipcMain, dialog, shell, window, send, t, unsaved, updater: options }) {
  /** Set while the interface saves everything before an update. */
  let saving = null;

  /** Resolves to whether the program may close now. */
  function confirmClose() {
    const name = unsaved();
    if (name === null) return Promise.resolve(true);
    const r = dialog.showMessageBoxSync(window(), {
      type: 'question', buttons: [t('saveBtn'), t('dontSave'), t('cancel')], defaultId: 0, cancelId: 2, message: t('saveChanges', { name }),
    });
    if (r !== 0) return Promise.resolve(r === 1);
    return new Promise((resolve) => {
      saving = resolve;
      send('app:save-and-close');
    });
  }

  const updater = createUpdater({ ...options, confirmClose, onState: (state) => send('update:state', state) });

  async function checkByHand() {
    const result = await updater.check({ manual: true });
    if (result === 'none') {
      await dialog.showMessageBox(window(), { type: 'info', title: t('checkUpdate'), message: t('updateNone'), detail: t('updateCurrent', { v: options.current }) });
    } else if (result === 'failed') {
      const r = await dialog.showMessageBox(window(), {
        type: 'warning', title: t('checkUpdate'), message: t('updateFailed'), detail: t('updateFailedDetail'), buttons: [t('updatePage'), t('cancel')], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (r.response === 0) await shell.openExternal(options.sources.releases);
    }
    // 'news' and a running download are in the bar of the window
  }

  const actions = {
    download: () => updater.download(),
    cancel: () => updater.cancel(),
    install: () => updater.install(),
    skip: () => updater.skip(),
    page: () => updater.state().page && shell.openExternal(updater.state().page),
  };
  ipcMain.handle('update:get', () => updater.state());
  ipcMain.handle('update:do', async (_e, action) => {
    if (typeof action === 'string' && Object.hasOwn(actions, action)) await actions[action]();
  });

  return {
    begin: updater.begin,
    stop: updater.stop,
    /** Nothing where updates cannot work (no key in the program, not packaged, not Windows). */
    menuItems: () => (updater.state().enabled ? [
      { label: t('checkUpdate'), click: () => void checkByHand() },
      { label: t('autoUpdate'), type: 'checkbox', checked: updater.state().auto, click: (item) => updater.setAuto(item.checked) },
    ] : []),
    /** The interface has saved everything (or could not). True when that was for an update, so the window stays for now. */
    saved(ok) {
      if (!saving) return false;
      const done = saving;
      saving = null;
      done(ok);
      return true;
    },
  };
}

/** Which agents are working on an answer: agents that only wait may be closed with the program. */
function createTurns() {
  const open = new Map();
  return {
    sent(agent, msg) {
      if (msg.method === 'session/prompt' && msg.id !== undefined) open.set(agent, (open.get(agent) ?? new Set()).add(msg.id));
    },
    received(agent, msg) {
      if (msg && msg.method === undefined && msg.id !== undefined) open.get(agent)?.delete(msg.id);
    },
    ended: (agent) => void open.delete(agent),
    any: () => [...open.values()].some((ids) => ids.size > 0),
  };
}

module.exports = { registerUpdates, createTurns };

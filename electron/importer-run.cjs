'use strict';

// One child owns the account at a time. A result ends the import, but the
// terminal can still be live. Only the owning child's close releases the slot.
function createImporterRuns(spawn, send, killDelay = 2000) {
  let current = null;
  let sequence = 0;
  const state = () => current ? { ...current.state } : null;
  const publish = () => send({ type: 'run', run: state() });
  const requireIdle = () => {
    if (current) throw new Error(current.state.holding ? '终端仍在连接，请先断开终端' : '已经有一轮导入在跑');
  };

  function cancel(id) {
    const task = current;
    if (!task || task.state.id !== id || task.state.stopping) return;
    const stop = (signal) => {
      if (current !== task || task.child.exitCode != null || task.child.signalCode != null) return;
      try {
        if (task.child.kill(signal)) return;
      } catch (err) {
        send({ type: 'error', kind: 'internal', message: err.message });
      }
      if (signal === 'SIGKILL') {
        task.state.stopping = false;
        publish();
      }
    };
    task.state.stopping = true;
    publish();
    task.timer = setTimeout(() => stop('SIGKILL'), killDelay);
    task.timer.unref();
    stop('SIGTERM');
  }

  function start(ctx, config, onEvent, onExit) {
    requireIdle();
    const task = {
      state: { id: ++sequence, terminal: !!config.terminal, holding: false, stopping: false },
    };
    task.child = spawn({
      ...ctx,
      onEvent(event) {
        if (current !== task || task.state.stopping) return;
        if (task.state.terminal && !task.state.holding && (
          (event.type === 'result' && !event.summary?.terminal) ||
          (!config.import && event.type === 'stage' && event.name === 'terminal' && event.status === 'start')
        )) {
          task.state.holding = true;
          publish();
        }
        onEvent(event);
      },
      onExit(code) {
        if (current !== task) return;
        clearTimeout(task.timer);
        current = null;
        send({ type: 'exit', code, terminal: task.state.terminal });
        onExit?.(code);
      },
    });
    current = task;
    publish();
    const input = task.child.stdin;
    input.on('error', (err) => {
      if (current !== task || task.state.stopping) return;
      send({ type: 'error', kind: 'internal', message: err.message });
      cancel(task.state.id);
    });
    input.write(JSON.stringify(config) + '\n');
    if (!config.terminal) input.end();
  }

  function write(id, line) {
    const text = String(line ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!current || current.state.id !== id || !current.state.terminal || current.state.stopping || !current.child.stdin.writable) {
      throw new Error('终端没有连接');
    }
    if (text) current.child.stdin.write(text + '\n');
  }

  return { start, state, requireIdle, cancel, write };
}

module.exports = { createImporterRuns };

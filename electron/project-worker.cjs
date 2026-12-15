// Only one side may win the race between cancelling and publishing.
const { parentPort, workerData } = require('node:worker_threads');
const { root, expected, gate } = workerData;
import('../dist-project/build.mjs').then(({buildProject, previewOutput}) => {
  if (workerData.preview) {
    const { file, digest, scene } = workerData.preview;
    parentPort.postMessage(previewOutput(file, digest, scene));
    return;
  }
  const result = buildProject(root, expected, progress => {
    if (progress.phase === 'publish' && Atomics.compareExchange(gate, 0, 0, 1) !== 0) return false;
    parentPort.postMessage({ progress });
  });
  parentPort.postMessage({ result });
}).catch(error => { throw error; });

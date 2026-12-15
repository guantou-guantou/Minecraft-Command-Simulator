// Keep project tests and compression off the desktop event loop.
const { parentPort, workerData } = require('node:worker_threads');
import('../dist-project/build.mjs').then(({buildProject}) => {
  parentPort.postMessage(buildProject(workerData.root,workerData.expected));
}).catch(error => { throw error; });

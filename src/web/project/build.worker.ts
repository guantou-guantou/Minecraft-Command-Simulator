import { generate, type BuildInput } from './generate.ts';

addEventListener('message', (e: MessageEvent<BuildInput>) => generate(e.data, (m) => postMessage(m)));

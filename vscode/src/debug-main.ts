import { DebugSession } from './debug.ts';

/** The debug adapter as a process: Debug Adapter Protocol messages framed with Content-Length on stdin and stdout. */
const send = (message: Record<string, unknown>) => {
  const body = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const session = new DebugSession(send, () => setTimeout(() => process.exit(0), 50));
let buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())?.[1]);
    if (!Number.isFinite(length) || buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString('utf8');
    buffer = buffer.subarray(end + 4 + length);
    session.handle(JSON.parse(body));
  }
});
process.stdin.on('end', () => process.exit(0));

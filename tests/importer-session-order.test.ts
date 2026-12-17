import assert from 'node:assert/strict';
import test from 'node:test';
import { Reliability, encodeDatagram } from '../src/importer/net/raknet.ts';
import { RaknetSession } from '../src/importer/net/session.ts';

const datagram = (seq: number, orderIndex: number, tag: number) =>
  encodeDatagram({
    sequence: seq,
    packets: [{ reliability: Reliability.ReliableOrdered, reliableIndex: orderIndex, sequenceIndex: 0, orderIndex, orderChannel: 0, split: null, body: new Uint8Array([0xfe, tag]) }],
  });

const rig = () => {
  const optionHandler: number[] = [];
  const linkHandler: number[] = [];
  const session = new RaknetSession({ address: '127.0.0.1:1', protocol: 898, onPayload: (p) => optionHandler.push(p[1]) });
  session.onPayload = (p) => linkHandler.push(p[1]);
  const feed = (seq: number, order: number, tag: number) => (session as unknown as { receive(b: Uint8Array): void }).receive(datagram(seq, order, tag));
  return { feed, optionHandler, linkHandler };
};

test('有序流：乱序到达的包按顺序交给 BedrockLink 装上的处理函数，不会丢进默认处理函数', () => {
  const { feed, optionHandler, linkHandler } = rig();
  feed(0, 0, 10);
  feed(1, 2, 12); // 先到的 2 被扣住
  feed(2, 3, 13);
  feed(3, 1, 11); // 1 一到，1、2、3 依次放出
  assert.deepEqual(linkHandler, [10, 11, 12, 13]);
  assert.deepEqual(optionHandler, [], 'the default handler must see nothing');
});

test('有序流：被缓冲后放出的包，服务端重发时算重复，不会再交付一次（再交付会让连续的 CTR 密钥流错位）', () => {
  const { feed, linkHandler } = rig();
  feed(0, 0, 10);
  feed(1, 2, 12);
  feed(2, 1, 11);
  assert.deepEqual(linkHandler, [10, 11, 12]);
  feed(3, 2, 12); // retransmission of 2
  feed(4, 1, 11); // retransmission of 1
  assert.deepEqual(linkHandler, [10, 11, 12], 'retransmissions are dropped');
});

test('RakNet disconnect notification closes the active session without becoming a game payload', () => {
  const states: string[] = [];
  const session = new RaknetSession({ address: '127.0.0.1:1', protocol: 898,
    onPayload: () => assert.fail('unexpected game payload'), onState: state => states.push(state) });
  session.state = 'connected';
  const packet = encodeDatagram({ sequence: 1, packets: [{ reliability: Reliability.ReliableOrdered,
    reliableIndex: 0, sequenceIndex: 0, orderIndex: 0, orderChannel: 0, split: null, body: Uint8Array.of(0x15) }] });
  (session as unknown as { receive(b: Uint8Array): void }).receive(packet);
  assert.deepEqual(states, ['closed']);
});

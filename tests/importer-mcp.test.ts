import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  computeCheckNumAnswer,
  extractMcpModuleInfo,
  mcpInternals,
  OFFICIAL_WINDOWS_MCP_ENVIRONMENT,
} from '../src/importer/netease/mcp.ts';
import { checkNumReply } from '../src/importer/netease/challenge.ts';

// Values recorded from the real game stay on the developer's computer (.gitignore):
// the tests that need them are skipped where the files are missing, such as in CI.
const challengeFile = new URL('./fixtures/mcp-challenge.hex', import.meta.url);
const vectorFile = new URL('./fixtures/mcp-vectors.local.json', import.meta.url);

type Vector = { salt1: string; salt2: string; answer: unknown[] };
type LocalVectors = {
  challenge: { salt1: string; salt2: string };
  preUpdate: { engineVersion: string; patchVersion: string; vectors: Vector[] };
  current: { salt1: string; salt2: string; valM: string };
};
const local = existsSync(vectorFile)
  ? JSON.parse(readFileSync(vectorFile, 'utf8')) as LocalVectors
  : undefined;
const skipVectors = local ? false : 'needs the local vectors';
const skipChallenge = local && existsSync(challengeFile) ? false : 'needs the local capture';

const moduleOf = (v: { salt1: string; salt2: string }) => ({
  salt1: Buffer.from(v.salt1, 'latin1'),
  salt2: Buffer.from(v.salt2, 'latin1'),
});
// Made-up salts for the tests that run everywhere.
const SYNTHETIC = moduleOf({ salt1: 'ab', salt2: 'synthetic' });

test('mcp: rotor vector matches the official native cipher', () => {
  const cipherHex = 'd600ba4387bba3216b2303ed25002b3ed52513bbf34c815d95d7dd2c97df4403ddda47f23e169f21a4235bcbcf615c675335eb1049292880add714eefd7c42e92507857d2fa74d8ac4c26f77811ff0b2f98d020e02a42c23803a48f2c38d3fa6d34909b4';
  const plainHex = '726f746f722d636865636b2d303132333435363738392d4142434445464748494a4b4c4d4e4f505152535455565758595a2d6162636465666768696a6b6c6d6e6f707172737475767778797a2d21402324255e262a28295f2b2d3d5b5d7b7d3b3a2c2e3c';
  const cipher = new mcpInternals.RotorCipher(mcpInternals.ROTOR_KEY);
  assert.equal(
    cipher.decrypt(Buffer.from(cipherHex, 'hex')).toString('hex'),
    plainHex,
  );
  assert.equal(
    cipher.encrypt(Buffer.from(plainHex, 'hex')).toString('hex'),
    cipherHex,
  );
});

test('mcp: decodes the real challenge and extracts its dynamic salts', { skip: skipChallenge }, () => {
  const info = extractMcpModuleInfo(readFileSync(challengeFile, 'utf8').trim());
  assert.equal(info.salt1.toString('latin1'), local!.challenge.salt1);
  assert.equal(info.salt2.toString('latin1'), local!.challenge.salt2);
});

test('mcp: answer reconstruction matches the recorded calls', { skip: skipVectors }, () => {
  const { engineVersion, patchVersion, vectors } = local!.preUpdate;
  assert.ok(vectors.length > 0);
  for (const vector of vectors) {
    const answer = computeCheckNumAnswer(
      'testsalt',
      moduleOf(vector),
      { ...OFFICIAL_WINDOWS_MCP_ENVIRONMENT, engineVersion, patchVersion },
    );
    assert.deepEqual(answer, vector.answer);
  }
});

test('mcp: updated-client salts reproduce the recorded value', { skip: skipVectors }, () => {
  const answer = computeCheckNumAnswer('testsalt', moduleOf(local!.current), OFFICIAL_WINDOWS_MCP_ENVIRONMENT);
  assert.equal(answer[0], local!.current.valM);
  assert.equal(answer[2], false);
  assert.equal(answer[6], 3);
});

test('mcp: the answer for made-up salts stays the same', () => {
  // Regression values computed by this implementation, not recorded from the game.
  const answer = computeCheckNumAnswer(
    'testsalt',
    SYNTHETIC,
    { ...OFFICIAL_WINDOWS_MCP_ENVIRONMENT, localPlayerId: '-123456789' },
  );
  assert.deepEqual(answer, ['a957e7ff233f8dac15ccea14507d1861', '13d4c197f1b8f202bd861d0920fea8b2', false, [], '', '', 3, 'cf3a03c27eae7981a0edc97118970537']);
});

test('mcp: the local player id is hashed as given', () => {
  const module = SYNTHETIC;
  const minusOne = computeCheckNumAnswer('testsalt', module);
  const player = computeCheckNumAnswer('testsalt', module, {
    ...OFFICIAL_WINDOWS_MCP_ENVIRONMENT,
    // Synthetic id: do not copy a captured player id into the repository.
    localPlayerId: 'synthetic-local-player',
  });
  // valM only depends on the small salt, so h3 and sign must change with the player id.
  assert.equal(player[0], minusOne[0]);
  assert.notEqual(player[7], minusOne[7]);
  assert.notEqual(player[1], minusOne[1]);
});

test('mcp: SetMCPCheckNum carries the answer list directly', () => {
  const answer = ['valM', 'sign', false, [], '', '', 3, 'h3'];
  assert.deepEqual(checkNumReply(answer), ['SetMCPCheckNum', answer, null]);
});

test('mcp: invalid challenge hex is rejected', () => {
  assert.throws(() => extractMcpModuleInfo('xyz'));
  assert.throws(() => extractMcpModuleInfo('00'));
});

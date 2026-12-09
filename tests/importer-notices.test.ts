import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(p, 'utf8');

/** 每个标了"移植"的源文件都必须在 NOTICES 里出现，反之亦然。 */
test('THIRD-PARTY-NOTICES lists every file that says it was ported, and nothing that does not exist', () => {
  const notices = read('THIRD-PARTY-NOTICES.md');
  const ported = [
    'src/importer/naccount/crypto.ts',
    'src/importer/naccount/mpay.ts',
    'src/importer/naccount/mpay-sms.ts',
    'src/importer/naccount/link.ts',
    'src/importer/naccount/api.ts',
    'src/importer/identity.ts',
    'src/importer/plan.ts',
    'src/importer/auth/verify-server.ts',
  ];
  for (const file of ported) {
    assert.ok(existsSync(file), `${file} 不存在了，NOTICES 需要更新`);
    assert.ok(notices.includes(file), `${file} 标了移植，但 NOTICES 里没有`);
  }
  // 反向：NOTICES 里提到的路径都得真实存在
  for (const m of notices.matchAll(/`(src\/[^`]+?\.(?:ts|tsx))`/g)) {
    assert.ok(existsSync(m[1]), `NOTICES 提到 ${m[1]}，但文件不存在`);
  }
});

test('THIRD-PARTY-NOTICES carries no credentials, server numbers or captures', () => {
  const notices = read('THIRD-PARTY-NOTICES.md');
  for (const bad of [/1[3-9]\d{9}/, /\b\d{17,19}\b/, /secret_key/, /token\s*[:=]\s*\S{16,}/i]) {
    assert.doesNotMatch(notices, bad, `NOTICES 里出现了疑似凭据/服务器号：${bad}`);
  }
});

test('the license files the notices point at exist', () => {
  const notices = read('THIRD-PARTY-NOTICES.md');
  assert.match(notices, /MIT/);
  assert.ok(existsSync('LICENSE'));
  assert.match(read('LICENSE'), /MIT License/);
  // 生成数据的来源包必须在 devDependencies 里
  const pkg = JSON.parse(read('package.json')) as { devDependencies?: Record<string, string> };
  assert.ok(pkg.devDependencies?.['@minecraft/vanilla-data'], '@minecraft/vanilla-data 必须留着，ids 靠它生成');
  assert.ok(readdirSync('src/language').includes('ids.generated.ts'));
});

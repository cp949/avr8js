import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = fileURLToPath(new URL('../packages/avr8js/', import.meta.url));
const temporaryDir = mkdtempSync(join(tmpdir(), 'avr8js-package-'));

try {
  const [npm, ...npmArgs] =
    process.platform === 'win32'
      ? [process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')]
      : ['npm'];
  const [archive] = JSON.parse(
    execFileSync(
      npm,
      [...npmArgs, 'pack', '--ignore-scripts', '--json', '--pack-destination', temporaryDir],
      {
        cwd: packageDir,
        encoding: 'utf8',
      },
    ),
  );
  assert.equal(archive.name, 'avr8js');
  const files = new Set(archive.files.map(({ path }) => path));
  for (const path of [
    'LICENSE',
    'README.md',
    'dist/cjs/index.js',
    'dist/esm/index.js',
    'dist/esm/index.d.ts',
  ]) {
    assert(files.has(path), `패키지 파일 누락: ${path}`);
  }
  assert(
    !archive.files.some(({ path }) => /(^|\/)(src|benchmark|node_modules)\/|\.spec\./.test(path)),
  );

  const manifestPath = join(temporaryDir, 'package.json');
  writeFileSync(manifestPath, '{"private":true}\n');
  execFileSync(
    npm,
    [
      ...npmArgs,
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      join(temporaryDir, archive.filename),
    ],
    { cwd: temporaryDir, stdio: 'pipe' },
  );
  const require = createRequire(manifestPath);
  const manifest = require('avr8js/package.json');
  assert.equal(manifest.main, 'dist/cjs/index.js');
  assert.equal(manifest.module, './dist/esm/index.js');
  assert.equal(manifest.types, './dist/esm/index.d.ts');
  assert.equal(
    readFileSync(require.resolve('avr8js/LICENSE'), 'utf8'),
    readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'),
  );
  const { CPU, avrInstruction } = require('avr8js');
  const cpu = new CPU(new Uint16Array([0]));
  avrInstruction(cpu);
  assert.equal(cpu.cycles, 1);
  console.log('avr8js tarball 설치, 진입점, 라이선스와 CJS 실행 확인');
} finally {
  rmSync(temporaryDir, { recursive: true, force: true });
}

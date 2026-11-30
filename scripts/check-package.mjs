import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  assert.equal(archive.name, '@cp949/avr8js');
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
  // 어셈블러와 테스트 유틸리티는 저장소의 테스트만 src에서 가져다 쓴다.
  assert.deepEqual(
    archive.files
      .map(({ path }) => path)
      .filter((path) => /\/utils\/(assembler|test-utils)\./.test(path)),
    [],
    '테스트 전용 파일이 패키지에 포함됨',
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
  const manifest = require('@cp949/avr8js/package.json');
  assert.equal(manifest.main, 'dist/cjs/index.js');
  assert.equal(manifest.module, './dist/esm/index.js');
  assert.equal(manifest.types, './dist/esm/index.d.ts');
  // scope 패키지는 이 값이 없으면 비공개로 게시된다.
  assert.equal(manifest.publishConfig?.access, 'public');
  assert.equal(
    readFileSync(require.resolve('@cp949/avr8js/LICENSE'), 'utf8'),
    readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'),
  );
  const { CPU, avrInstruction } = require('@cp949/avr8js');
  const cpu = new CPU(new Uint16Array([0]));
  avrInstruction(cpu);
  assert.equal(cpu.cycles, 1);

  // 게시되는 선언 파일을 검사하려고 설치한 패키지를 기준으로 컴파일한다.
  copyFileSync(
    new URL('./package-types-consumer.ts', import.meta.url),
    join(temporaryDir, 'consumer.ts'),
  );
  writeFileSync(
    join(temporaryDir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022'],
        types: [],
      },
      files: ['consumer.ts'],
    }),
  );
  const workspaceRequire = createRequire(join(packageDir, 'package.json'));
  const typescriptManifest = workspaceRequire.resolve('typescript/package.json');
  const tsc = join(dirname(typescriptManifest), workspaceRequire(typescriptManifest).bin.tsc);
  try {
    execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json'], {
      cwd: temporaryDir,
      stdio: 'pipe',
    });
  } catch (error) {
    assert.fail(`공개 진입점 타입 검사 실패:\n${error.stdout}${error.stderr}`);
  }
  console.log('avr8js tarball 설치, 진입점, 라이선스, CJS 실행과 공개 타입 확인');
} finally {
  rmSync(temporaryDir, { recursive: true, force: true });
}

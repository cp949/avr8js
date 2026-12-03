// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { afterEach, expect, it, vi } from 'vitest';
import { buildHex, type HexiResult } from './src/compile';
import { AVRRunner } from './src/execute';

vi.mock('@wokwi/elements', () => ({}));
vi.mock('@cp949/avr8js', () => ({}));
vi.mock('./src/compile', () => ({ buildHex: vi.fn() }));
vi.mock('./src/execute', () => ({ AVRRunner: vi.fn() }));

function button(disabled = false) {
  return {
    disabled,
    click: undefined as (() => void | Promise<void>) | undefined,
    addEventListener(_event: string, callback: () => void | Promise<void>) {
      this.click = callback;
    },
  };
}

async function loadDemo() {
  vi.resetModules();
  const stop = vi.fn();
  vi.mocked(AVRRunner).mockImplementation(function (this: AVRRunner) {
    Object.assign(this, { portB: { addListener: vi.fn() }, usart: {}, execute: vi.fn(), stop });
    return this;
  });

  const runButton = button();
  const revertButton = button();
  const stopButton = button(true);
  const statusLabel = { textContent: '' };
  const elements: Record<string, object> = {
    '#run-button': runButton,
    '#revert-button': revertButton,
    '#stop-button': stopButton,
    '#status-label': statusLabel,
    '#compiler-output-text': { textContent: '' },
  };
  const getValue = () => '';
  const loadEditor = Object.assign((_modules: string[], callback: () => void) => callback(), {
    config: vi.fn(),
  });
  const alert = vi.fn();
  vi.stubGlobal('window', { require: loadEditor });
  vi.stubGlobal('document', { querySelector: (selector: string) => elements[selector] ?? {} });
  vi.stubGlobal('monaco', {
    editor: { create: () => ({ getValue, getModel: () => ({ getValue }) }) },
  });
  vi.stubGlobal('alert', alert);

  await import('./src/index');
  return { runButton, revertButton, stopButton, statusLabel, stop, alert };
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('컴파일 오류 응답을 받으면 Run과 예제 복원 버튼을 다시 활성화한다', async () => {
  const { runButton, revertButton, stopButton, alert } = await loadDemo();
  vi.mocked(buildHex).mockResolvedValue({ stderr: 'Compilation error', stdout: '', hex: '' });

  await runButton.click!();

  expect([runButton.disabled, revertButton.disabled, stopButton.disabled]).toEqual([
    false,
    false,
    true,
  ]);
  expect(alert).not.toHaveBeenCalled();
});

it('실행 중에는 Stop만 활성화하고 중지 후 Run과 예제 복원 버튼을 활성화한다', async () => {
  const { runButton, revertButton, stopButton, stop } = await loadDemo();
  vi.mocked(buildHex).mockResolvedValue({ stderr: '', stdout: '', hex: ':00000001FF' });

  await runButton.click!();
  expect([runButton.disabled, revertButton.disabled, stopButton.disabled]).toEqual([
    true,
    true,
    false,
  ]);

  await stopButton.click!();
  expect([runButton.disabled, revertButton.disabled, stopButton.disabled]).toEqual([
    false,
    false,
    true,
  ]);
  expect(stop).toHaveBeenCalledOnce();
});

it('컴파일을 중지하고 다시 실행하면 이전 요청이 새 컴파일 문구를 지우지 않는다', async () => {
  const { runButton, stopButton, statusLabel, alert } = await loadDemo();
  let rejectFirst: (error: Error) => void;
  let resolveSecond: (result: HexiResult) => void;
  const first = new Promise<HexiResult>((_resolve, reject) => {
    rejectFirst = reject;
  });
  const second = new Promise<HexiResult>((resolve) => {
    resolveSecond = resolve;
  });
  vi.mocked(buildHex).mockReturnValueOnce(first).mockReturnValueOnce(second);

  const cancelled = runButton.click!();
  expect(stopButton.disabled).toBe(false);
  expect(statusLabel.textContent).toBe('Compiling...');

  await stopButton.click!();
  expect(runButton.disabled).toBe(false);
  expect(stopButton.disabled).toBe(true);
  expect(statusLabel.textContent).toBe('');

  const restarted = runButton.click!();
  rejectFirst(new Error('취소한 컴파일 오류'));
  await cancelled;
  expect(statusLabel.textContent).toBe('Compiling...');
  expect(runButton.disabled).toBe(true);
  expect(stopButton.disabled).toBe(false);
  expect(alert).not.toHaveBeenCalled();

  resolveSecond({ stderr: 'Compilation error', stdout: '', hex: '' });
  await restarted;
  expect(runButton.disabled).toBe(false);
  expect(statusLabel.textContent).toBe('');
});

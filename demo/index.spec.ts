// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { afterEach, expect, it, vi } from 'vitest';
import { buildHex } from './src/compile';
import { AVRRunner } from './src/execute';

vi.mock('@wokwi/elements', () => ({}));
vi.mock('avr8js', () => ({}));
vi.mock('./src/compile', () => ({ buildHex: vi.fn() }));
vi.mock('./src/execute', () => ({ AVRRunner: vi.fn() }));

function button(disabled = false) {
  return {
    disabled,
    click: undefined as (() => void | Promise<void>) | undefined,
    addEventListener(_event: string, callback: () => void | Promise<void>) {
      this.click = callback;
    },
    setAttribute() {
      this.disabled = true;
    },
    removeAttribute() {
      this.disabled = false;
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
  const elements: Record<string, object> = {
    '#run-button': runButton,
    '#revert-button': revertButton,
    '#stop-button': stopButton,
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
  return { runButton, revertButton, stopButton, stop, alert };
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

it.each(['컴파일', '실행기 초기화'])(
  '%s 예외가 발생하면 Stop을 비활성 상태로 유지한다',
  async (stage) => {
    const { runButton, revertButton, stopButton, alert } = await loadDemo();
    if (stage === '컴파일') {
      vi.mocked(buildHex).mockRejectedValue(new Error(stage));
    } else {
      vi.mocked(buildHex).mockResolvedValue({ stderr: '', stdout: '', hex: ':00000001FF' });
      vi.mocked(AVRRunner).mockImplementationOnce(function () {
        throw new Error(stage);
      });
    }

    await runButton.click!();

    expect([runButton.disabled, revertButton.disabled, stopButton.disabled]).toEqual([
      false,
      false,
      true,
    ]);
    expect(alert).toHaveBeenCalledOnce();
  },
);

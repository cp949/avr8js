// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { expect, it, vi } from 'vitest';
import type { buildHex, HexiResult } from './src/compile';
import { ExecutionSession, type ExecutionState } from './src/execution-session';

const hex = ':00000001FF';

/** 컴파일러와 실행기의 호출을 기록하는 실행 세션을 구성한다. */
function setup() {
  const compile = vi
    .fn<typeof buildHex>()
    .mockResolvedValue({ stdout: '컴파일 출력', stderr: '', hex });
  const runner = { start: vi.fn(), stop: vi.fn() };
  const createRunner = vi.fn<(program: Uint16Array) => typeof runner>().mockReturnValue(runner);
  const states: ExecutionState[] = [];
  const showCompilerOutput = vi.fn();
  const session = new ExecutionSession({
    compile,
    createRunner,
    onStateChange: (state) => states.push(state),
    showCompilerOutput,
  });
  return { session, compile, runner, createRunner, states, showCompilerOutput };
}

it('컴파일 중에는 재실행을 막고 실행기를 한 번만 중지한다', async () => {
  const { session, compile, runner, createRunner, states, showCompilerOutput } = setup();

  const running = session.run('sketch');
  expect(states).toEqual(['compiling']);
  await session.run('second sketch');
  await running;

  expect(compile).toHaveBeenCalledOnce();
  expect(compile.mock.calls[0][0]).toBe('sketch');
  expect(createRunner).toHaveBeenCalledOnce();
  expect(runner.start).toHaveBeenCalledOnce();
  expect(showCompilerOutput).toHaveBeenLastCalledWith('컴파일 출력\nProgram running...');
  expect(states).toEqual(['compiling', 'running']);

  session.stop();
  session.stop();
  expect(states).toEqual(['compiling', 'running', 'idle']);
  expect(runner.stop).toHaveBeenCalledOnce();
});

it.each(['성공', '실패'] as const)(
  '취소한 컴파일이 늦게 %s해도 새 실행을 유지한다',
  async (outcome) => {
    const { session, compile, runner, createRunner, states, showCompilerOutput } = setup();
    let resolveFirst: (result: HexiResult) => void;
    let rejectFirst: (error: Error) => void;
    const first = new Promise<HexiResult>((resolve, reject) => {
      resolveFirst = resolve;
      rejectFirst = reject;
    });
    compile.mockReturnValueOnce(first);

    const cancelled = session.run('first sketch');
    session.stop();
    expect(states).toEqual(['compiling', 'idle']);

    await session.run('second sketch');
    const [, firstSignal] = compile.mock.calls[0];
    const [, secondSignal] = compile.mock.calls[1];
    expect(firstSignal?.aborted).toBe(true);
    expect(secondSignal?.aborted).toBe(false);

    if (outcome === '성공') {
      resolveFirst({ stdout: '취소한 컴파일 출력', stderr: '', hex });
    } else {
      rejectFirst(new Error('취소한 컴파일 오류'));
    }
    await cancelled;

    expect(states).toEqual(['compiling', 'idle', 'compiling', 'running']);
    expect(showCompilerOutput.mock.calls).toEqual([
      ['컴파일 출력'],
      ['컴파일 출력\nProgram running...'],
    ]);
    expect(createRunner).toHaveBeenCalledOnce();
    expect(runner.start).toHaveBeenCalledOnce();
    expect(runner.stop).not.toHaveBeenCalled();
  },
);

it('HEX가 없으면 컴파일 오류를 표시하고 대기 상태로 복귀한다', async () => {
  const { session, compile, createRunner, states, showCompilerOutput } = setup();
  compile.mockResolvedValueOnce({ stdout: '컴파일 출력', stderr: '컴파일 오류', hex: '' });

  await session.run('sketch');

  expect(showCompilerOutput).toHaveBeenCalledExactlyOnceWith('컴파일 오류');
  expect(createRunner).not.toHaveBeenCalled();
  expect(states).toEqual(['compiling', 'idle']);
});

it('잘못된 HEX를 실행 전에 거부하고 다음 컴파일 결과로 다시 실행한다', async () => {
  const { session, compile, createRunner, runner, states, showCompilerOutput } = setup();
  compile
    .mockResolvedValueOnce({
      stdout: '',
      stderr: '컴파일 진단',
      hex: ':02000000FFCF31\n:00000001FF',
    })
    .mockResolvedValueOnce({ stdout: '', stderr: '', hex: ':02000000FFCF30\n:00000001FF' });

  await session.run('sketch');

  expect(showCompilerOutput).toHaveBeenLastCalledWith(
    expect.stringMatching(/^컴파일 진단\n.*line 1.*checksum/i),
  );
  expect(createRunner).not.toHaveBeenCalled();
  expect(runner.start).not.toHaveBeenCalled();
  expect(states).toEqual(['compiling', 'idle']);

  await session.run('sketch retry');

  expect(createRunner).toHaveBeenCalledOnce();
  expect(createRunner.mock.calls[0][0][0]).toBe(0xcfff);
  expect(states).toEqual(['compiling', 'idle', 'compiling', 'running']);
});

it.each(['컴파일', '실행기 생성', '실행 시작'] as const)(
  '%s 예외가 발생하면 대기 상태로 복귀하고 다시 실행할 수 있다',
  async (stage) => {
    const { session, compile, runner, createRunner, states, showCompilerOutput } = setup();
    const error = new Error(stage);
    const throwError = () => {
      throw error;
    };
    if (stage === '컴파일') {
      compile.mockRejectedValueOnce(error);
    } else if (stage === '실행기 생성') {
      createRunner.mockImplementationOnce(throwError);
    } else {
      runner.start.mockImplementationOnce(throwError);
    }

    await expect(session.run('sketch')).rejects.toBe(error);
    expect(states).toEqual(['compiling', 'idle']);
    expect(runner.stop).toHaveBeenCalledTimes(stage === '실행 시작' ? 1 : 0);
    if (stage !== '컴파일') {
      expect(showCompilerOutput).toHaveBeenLastCalledWith('컴파일 출력');
    }

    await session.run('sketch retry');
    expect(states).toEqual(['compiling', 'idle', 'compiling', 'running']);
  },
);

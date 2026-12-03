// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { HexiResult } from './compile';
import { loadProgramMemory } from './intelhex';

export type ExecutionState = 'idle' | 'compiling' | 'running';

interface ExecutionRunner {
  start(): void;
  stop(): void;
}

interface ExecutionSessionOptions {
  compile(source: string, signal: AbortSignal): Promise<HexiResult>;
  createRunner(program: Uint16Array): ExecutionRunner;
  onStateChange(state: ExecutionState): void;
  showCompilerOutput(output: string): void;
}

export class ExecutionSession {
  private state: ExecutionState = 'idle';
  private compilation?: AbortController;
  private runner?: ExecutionRunner;

  constructor(private readonly options: ExecutionSessionOptions) {}

  async run(source: string) {
    if (this.state !== 'idle') {
      return;
    }
    const compilation = new AbortController();
    this.compilation = compilation;
    this.setState('compiling');

    try {
      const { compile, createRunner, showCompilerOutput } = this.options;
      const { hex, stderr, stdout } = await compile(source, compilation.signal);
      if (compilation.signal.aborted) {
        return;
      }

      const output = stderr || stdout;
      if (!hex) {
        showCompilerOutput(output);
        this.setState('idle');
        return;
      }

      const loaded = loadProgramMemory(hex);
      if (loaded.ok === false) {
        const message = `Intel HEX loading failed at line ${loaded.line}: ${loaded.reason}`;
        showCompilerOutput(output ? `${output}\n${message}` : message);
        this.setState('idle');
        return;
      }

      showCompilerOutput(output);
      this.runner = createRunner(loaded.program);
      this.runner.start();
      showCompilerOutput(output + '\nProgram running...');
      this.setState('running');
    } catch (error) {
      if (compilation.signal.aborted) {
        return;
      }
      this.reset();
      throw error;
    } finally {
      if (this.compilation === compilation) {
        this.compilation = undefined;
      }
    }
  }

  stop() {
    if (this.state === 'compiling') {
      const compilation = this.compilation;
      this.compilation = undefined;
      compilation?.abort();
      this.setState('idle');
    } else if (this.state === 'running') {
      this.reset();
    }
  }

  private reset() {
    const runner = this.runner;
    this.runner = undefined;
    try {
      runner?.stop();
    } finally {
      this.setState('idle');
    }
  }

  private setState(state: ExecutionState) {
    this.state = state;
    this.options.onStateChange(state);
  }
}

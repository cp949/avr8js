// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { HexiResult } from './compile';

export type ExecutionState = 'idle' | 'compiling' | 'running';

interface ExecutionRunner {
  start(): void;
  stop(): void;
}

interface ExecutionSessionOptions {
  compile(source: string): Promise<HexiResult>;
  createRunner(hex: string): ExecutionRunner;
  onStateChange(state: ExecutionState): void;
  showCompilerOutput(output: string): void;
}

export class ExecutionSession {
  private state: ExecutionState = 'idle';
  private runner?: ExecutionRunner;

  constructor(private readonly options: ExecutionSessionOptions) {}

  async run(source: string) {
    if (this.state !== 'idle') {
      return;
    }
    this.setState('compiling');

    try {
      const { compile, createRunner, showCompilerOutput } = this.options;
      const { hex, stderr, stdout } = await compile(source);
      const output = stderr || stdout;
      if (!hex) {
        showCompilerOutput(output);
        this.setState('idle');
        return;
      }

      showCompilerOutput(output + '\nProgram running...');
      this.runner = createRunner(hex);
      this.runner.start();
      this.setState('running');
    } catch (error) {
      this.reset();
      throw error;
    }
  }

  stop() {
    if (this.state === 'running') {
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

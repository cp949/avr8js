// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRInterruptConfig, CPU, CPUMemoryHook } from '../cpu/cpu';

type RegisterKind = 'flagRegister' | 'enableRegister';

const timerHooks = new WeakMap<
  CPUMemoryHook,
  { kind: RegisterKind; interrupts: AVRInterruptConfig[] }
>();

export function registerTimerInterrupts(
  cpu: CPU,
  interrupts: readonly [AVRInterruptConfig, ...AVRInterruptConfig[]],
  {
    clearOnly = [],
    preserveExistingHooks = false,
  }: { clearOnly?: readonly AVRInterruptConfig[]; preserveExistingHooks?: boolean } = {},
) {
  registerHook(cpu, 'flagRegister', [...interrupts, ...clearOnly], preserveExistingHooks);
  registerHook(cpu, 'enableRegister', [...interrupts], preserveExistingHooks);
}

function registerHook(
  cpu: CPU,
  kind: RegisterKind,
  interrupts: AVRInterruptConfig[],
  preserveExistingHook: boolean,
) {
  const address = interrupts[0][kind];
  const currentHook = cpu.writeHooks[address];
  const registered = currentHook && timerHooks.get(currentHook);
  if (registered?.kind === kind) {
    registered.interrupts.push(...interrupts);
    return;
  }

  const previousHook = preserveExistingHook ? currentHook : undefined;
  const hook: CPUMemoryHook = (value, oldValue, addr, mask) => {
    previousHook?.(value, oldValue, addr, mask);
    if (kind === 'flagRegister') {
      const flags = value & mask;
      for (const interrupt of interrupts) {
        cpu.clearInterruptByFlag(interrupt, flags);
      }
      return true;
    }

    for (const interrupt of interrupts) {
      cpu.updateInterruptEnable(interrupt, value);
    }
  };
  timerHooks.set(hook, { kind, interrupts });
  cpu.writeHooks[address] = hook;
}

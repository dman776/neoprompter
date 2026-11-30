import { describe, expect, it } from 'vitest';
import type { NetworkInterfaces } from '../api/addresses';
import { createNetworkWatcher } from './networkWatcher';

const wifi = (address: string) => ({ address, family: 'IPv4', internal: false });

function setup(initial: NetworkInterfaces) {
  let current = initial;
  let changes = 0;
  const watcher = createNetworkWatcher({
    interfaces: () => current,
    onChange: () => (changes += 1),
  });
  return {
    check: () => watcher.check(),
    set: (next: NetworkInterfaces) => (current = next),
    changes: () => changes,
  };
}

describe('Network watcher', () => {
  it('says nothing the first time it looks', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    expect(w.changes()).toBe(0);
  });

  it('says nothing while the network stays the same', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    w.check();
    expect(w.changes()).toBe(0);
  });

  it('says so once when the computer gets a different address', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    w.set({ en0: [wifi('10.0.0.7')] });
    w.check();
    w.check();
    expect(w.changes()).toBe(1);
  });

  it('says so when the computer joins a network', () => {
    const w = setup({});
    w.check();
    w.set({ en0: [wifi('192.168.1.20')] });
    w.check();
    expect(w.changes()).toBe(1);
  });

  it('says so when the computer leaves its network', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    w.set({});
    w.check();
    expect(w.changes()).toBe(1);
  });

  it('does not mind the order the interfaces are listed in', () => {
    const w = setup({ en0: [wifi('192.168.1.20')], en1: [wifi('10.0.0.7')] });
    w.check();
    w.set({ en1: [wifi('10.0.0.7')], en0: [wifi('192.168.1.20')] });
    w.check();
    expect(w.changes()).toBe(0);
  });

  it('ignores loopback and other internal addresses', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    w.set({
      en0: [wifi('192.168.1.20')],
      lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    });
    w.check();
    expect(w.changes()).toBe(0);
  });

  it('ignores IPv6 addresses, which rotate on their own', () => {
    const w = setup({ en0: [wifi('192.168.1.20')] });
    w.check();
    w.set({
      en0: [wifi('192.168.1.20'), { address: '2606:e2c0::1408', family: 'IPv6', internal: false }],
    });
    w.check();
    expect(w.changes()).toBe(0);
  });
});

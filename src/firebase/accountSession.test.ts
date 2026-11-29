// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptWelcome, beginAccountSession, INACTIVITY_LIMIT, monitorAccountSession, needsWelcome } from './accountSession';

describe('account inactivity', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    acceptWelcome();
  });

  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  it('counts two hours from the most recent activity and requests the welcome screen', () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    beginAccountSession('reader', false);
    stop = monitorAccountSession('reader', () => true, signOut, vi.fn());
    vi.advanceTimersByTime(INACTIVITY_LIMIT - 1);
    document.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(INACTIVITY_LIMIT - 1);
    expect(signOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(needsWelcome()).toBe(true);
  });

  it('checks the stored time before restoring a session after reopening', () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    const ready = vi.fn();
    beginAccountSession('reader', false);
    vi.advanceTimersByTime(INACTIVITY_LIMIT);
    stop = monitorAccountSession('reader', () => true, signOut, ready);
    expect(signOut).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    expect(needsWelcome()).toBe(true);
    beginAccountSession('reader', false);
    expect(needsWelcome()).toBe(false);
  });

  it('retains a remembered session across reopening and extended inactivity', () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    const ready = vi.fn();
    beginAccountSession('reader', true);
    vi.advanceTimersByTime(INACTIVITY_LIMIT * 5);
    stop = monitorAccountSession('reader', () => true, signOut, ready);
    vi.advanceTimersByTime(INACTIVITY_LIMIT * 5);
    expect(ready).toHaveBeenCalledOnce();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('waits for pending library changes before signing out', () => {
    let settled = false;
    const signOut = vi.fn().mockResolvedValue(undefined);
    beginAccountSession('reader', false);
    stop = monitorAccountSession('reader', () => settled, signOut, vi.fn());
    vi.advanceTimersByTime(INACTIVITY_LIMIT);
    expect(signOut).not.toHaveBeenCalled();
    settled = true;
    vi.advanceTimersByTime(5_000);
    expect(signOut).toHaveBeenCalledOnce();
  });
});

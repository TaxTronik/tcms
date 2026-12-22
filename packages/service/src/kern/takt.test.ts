import { afterEach, describe, expect, it, vi } from 'vitest';
import { TAKT_MS, takt } from './takt';

/** Rechnet `ms` am Stück (blockiert die Ereignisschleife). */
const rechne = (ms: number) => {
  const ende = performance.now() + ms;
  while (performance.now() < ende);
};

afterEach(() => vi.restoreAllMocks());

describe('takt', () => {
  it('gibt die Ereignisschleife frei, sobald die Rechenzeit erreicht ist', async () => {
    let andere = 0;
    const uhrwerk = setInterval(() => andere++, 1);
    const atme = takt(5);
    for (let i = 0; i < 20; i++) {
      rechne(6);
      await atme();
    }
    clearInterval(uhrwerk);
    expect(andere).toBeGreaterThanOrEqual(15);
  });

  it('unterbricht kurze Schritte nicht', async () => {
    const jetzt = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const pause = vi.spyOn(globalThis, 'setImmediate');
    const atme = takt();
    jetzt.mockReturnValue(1000 + TAKT_MS - 1);
    for (let i = 0; i < 100; i++) await atme();
    expect(pause).not.toHaveBeenCalled();
    jetzt.mockReturnValue(1000 + TAKT_MS);
    await atme();
    expect(pause).toHaveBeenCalledTimes(1);
    // Gezählt wird ab der letzten Freigabe.
    await atme();
    expect(pause).toHaveBeenCalledTimes(1);
  });
});

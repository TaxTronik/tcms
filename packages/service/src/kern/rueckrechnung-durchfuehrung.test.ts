import { describe, expect, it } from 'vitest';
import { pruefrundeZumStand } from './rueckrechnung-durchfuehrung';

describe('Prüfrunde zum Stichtag', () => {
  // Der Audit-Eintrag entsteht nach den Sperren, der Zeitpunkt der Zeile davor: Um
  // Mitternacht liegt der Schritt noch am Stichtag, sein Eintrag schon am nächsten Tag.
  const ende = new Date('2026-10-12T21:59:59.999Z');
  const zeile = {
    id: 'd1',
    begonnenAm: new Date('2026-10-05T08:00:00Z'),
    eingereichtAm: new Date('2026-10-12T21:59:59.900Z'),
    zurueckgewiesenAm: new Date('2026-10-06T08:00:00Z'),
    abgeschlossenAm: null,
    entfallenAm: null,
    durchgefuehrtVon: 'vertretung',
    mandantBestaetigtVon: null,
  };
  const schritt = (aktion: string, actorId: string, at: string) => ({
    aktion: `tcms.durchfuehrung.${aktion}`,
    actorId,
    at: new Date(at),
  });
  const frueher = [
    schritt('begonnen', 'zustaendig', '2026-10-05T08:00:00Z'),
    schritt('eingereicht', 'zustaendig', '2026-10-05T09:00:00Z'),
    schritt('zurueckgewiesen', 'kanzlei', '2026-10-06T08:00:00Z'),
  ];

  it('nennt zur Einreichung der Zeile auch ihre Person', () => {
    const z = pruefrundeZumStand(zeile, frueher, ende);
    expect(z.eingereichtAm).toEqual(zeile.eingereichtAm);
    expect(z.durchgefuehrtVon).toBe('vertretung');
  });

  it('nennt zur früheren Einreichung die Person aus dem Audit', () => {
    const spaeter = { ...zeile, eingereichtAm: new Date('2026-10-13T08:00:00Z') };
    const z = pruefrundeZumStand(spaeter, frueher, ende);
    expect(z.eingereichtAm).toEqual(new Date('2026-10-05T09:00:00Z'));
    expect(z.durchgefuehrtVon).toBe('zustaendig');
  });
});

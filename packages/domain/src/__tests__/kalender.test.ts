import { describe, expect, it, vi } from 'vitest';
import {
  fmtDatum,
  fmtDatumKurz,
  fmtDatumZeit,
  isoDatum,
  kalenderjahr,
  kalendertag,
  kalendertagVon,
  monatSchluessel,
  monatsPeriode,
  nachTag,
  tageZwischen,
  tagesbeginn,
  tagesende,
  utc,
} from '../index';

const z = (iso: string) => new Date(iso);

describe('Kalendertag (Europe/Berlin) eines Zeitpunkts', () => {
  it('23:30 UTC im Winter ist in Berlin schon der nächste Tag (00:30 MEZ)', () => {
    expect(kalendertag(z('2026-11-16T23:30:00Z'))).toBe('2026-11-17');
    expect(kalendertag(z('2026-11-16T22:59:59.999Z'))).toBe('2026-11-16');
    expect(kalendertag(z('2026-11-16T23:00:00Z'))).toBe('2026-11-17');
  });

  it('22:30 UTC im Sommer ist in Berlin schon der nächste Tag (00:30 MESZ)', () => {
    expect(kalendertag(z('2026-07-17T22:30:00Z'))).toBe('2026-07-18');
    expect(kalendertag(z('2026-07-17T21:59:59.999Z'))).toBe('2026-07-17');
    expect(kalendertag(z('2026-07-17T23:30:00Z'))).toBe('2026-07-18');
  });

  it('Kalendertage (UTC-Mitternacht) bleiben derselbe Tag', () => {
    for (const d of [utc(2026, 1, 1), utc(2026, 3, 29), utc(2026, 10, 25), utc(2026, 12, 31)]) {
      expect(kalendertagVon(d).getTime()).toBe(d.getTime());
      expect(isoDatum(d)).toBe(d.toISOString().slice(0, 10));
    }
  });

  it('Jahreswechsel: 31.12. 23:30 UTC gehört zum neuen Jahr', () => {
    expect(kalenderjahr(z('2026-12-31T23:30:00Z'))).toBe(2027);
    expect(kalenderjahr(z('2026-12-31T22:59:59Z'))).toBe(2026);
    expect(kalenderjahr(utc(2027, 1, 1))).toBe(2027);
  });

  it('Formatierung nennt den Berliner Kalendertag, passend zu fmtDatumZeit', () => {
    const d = z('2026-11-17T23:30:00Z');
    expect(fmtDatum(d)).toBe('18.11.2026');
    expect(fmtDatumKurz(d)).toBe('18.11.');
    expect(isoDatum(d)).toBe('2026-11-18');
    expect(fmtDatumZeit(d).startsWith('18.11.2026')).toBe(true);
    expect(isoDatum(z('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
    expect(monatSchluessel(z('2026-11-30T23:30:00Z'))).toBe('2026-12');
  });

  it('nachTag und tageZwischen vergleichen Berliner Kalendertage', () => {
    const nacht = z('2026-11-17T23:30:00Z'); // 18.11., 00:30 Uhr
    expect(nachTag(nacht, utc(2026, 11, 17))).toBe(true);
    expect(nachTag(nacht, utc(2026, 11, 18))).toBe(false);
    expect(tageZwischen(utc(2026, 11, 17), nacht)).toBe(1);
    expect(tageZwischen(nacht, utc(2026, 11, 18))).toBe(0);
  });
});

describe('Tagesgrenzen (Europe/Berlin)', () => {
  it.each(['0000', '0001', '0099', '0100'])(
    'erhält das ISO-Jahr %s in Stichtagen und Perioden',
    (jahr) => {
      const tag = `${jahr}-02-01`;
      const instant = z(`${tag}T12:00:00Z`);
      expect(kalendertag(instant)).toBe(tag);
      expect(monatSchluessel(instant)).toBe(`${jahr}-02`);
      expect(monatsPeriode(Number(jahr), 2).von.toISOString().slice(0, 10)).toBe(tag);
      expect(monatsPeriode(Number(jahr), 2).bis.toISOString().slice(0, 10)).toBe(
        `${jahr}-02-${jahr === '0000' ? '29' : '28'}`,
      );
      expect(kalendertag(tagesbeginn(instant))).toBe(tag);
      expect(kalendertag(tagesende(instant))).toBe(tag);
    },
  );

  it('Tagesbeginn und -ende im Winter (MEZ) und Sommer (MESZ)', () => {
    expect(tagesbeginn(utc(2026, 11, 17)).toISOString()).toBe('2026-11-16T23:00:00.000Z');
    expect(tagesende(utc(2026, 11, 17)).toISOString()).toBe('2026-11-17T22:59:59.999Z');
    expect(tagesbeginn(utc(2026, 7, 17)).toISOString()).toBe('2026-07-16T22:00:00.000Z');
    expect(tagesende(utc(2026, 7, 17)).toISOString()).toBe('2026-07-17T21:59:59.999Z');
  });

  it('Tage der Zeitumstellung haben 23 bzw. 25 Stunden', () => {
    // 29.03.2026: 02:00 → 03:00 Uhr; 25.10.2026: 03:00 → 02:00 Uhr.
    const maerz =
      tagesende(utc(2026, 3, 29)).getTime() + 1 - tagesbeginn(utc(2026, 3, 29)).getTime();
    const okt =
      tagesende(utc(2026, 10, 25)).getTime() + 1 - tagesbeginn(utc(2026, 10, 25)).getTime();
    expect(maerz).toBe(23 * 3_600_000);
    expect(okt).toBe(25 * 3_600_000);
  });

  it('ein Zeitpunkt 00:30 Uhr Berliner Zeit liegt nach dem Ende des Vortags', () => {
    const nacht = z('2026-11-16T23:30:00Z'); // 17.11., 00:30 Uhr
    expect(nacht.getTime()).toBeGreaterThan(tagesende(utc(2026, 11, 16)).getTime());
    expect(nacht.getTime()).toBeLessThanOrEqual(tagesende(utc(2026, 11, 17)).getTime());
    // Tagesende eines Zeitpunkts ist das Ende seines Berliner Tags.
    expect(tagesende(nacht).toISOString()).toBe('2026-11-17T22:59:59.999Z');
  });

  it('ungültige Daten bleiben ungültig', () => {
    expect(Number.isNaN(tagesende(new Date(Number.NaN)).getTime())).toBe(true);
    expect(Number.isNaN(kalendertagVon(new Date(Number.NaN)).getTime())).toBe(true);
  });
});

describe('gemerkter Versatz je Tag (viele Zeitpunkte, Paket Leistung)', () => {
  // Unabhängige Rechnung: `Intl` je Zeitpunkt, ohne Speicher.
  const direkt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const HALBE_STUNDE = 1_800_000;

  it('ergibt je halber Stunde denselben Tag wie Intl, auch an Umstellungstagen und mehrfach', () => {
    // Umstellungen 2025–2027 mit Nachbartagen, dazu eine frühere Umstellung und ein Jahreswechsel.
    const tage = [
      '2025-03-29',
      '2025-10-25',
      '2026-03-28',
      '2026-10-24',
      '2027-03-27',
      '2027-10-30',
      '1980-04-05',
      '2026-12-30',
    ];
    for (const runde of [1, 2]) {
      for (const tag of runde === 1 ? tage : [...tage].reverse()) {
        const beginn = z(`${tag}T00:00:00Z`).getTime();
        for (let i = 0; i < 3 * 48; i++) {
          for (const ms of [i * HALBE_STUNDE + 1, (i + 1) * HALBE_STUNDE - 1]) {
            const d = new Date(beginn + ms);
            if (kalendertag(d) !== direkt.format(d))
              expect(`${d.toISOString()} ${kalendertag(d)}`).toBe(
                `${d.toISOString()} ${direkt.format(d)}`,
              );
          }
        }
      }
    }
  });

  it('fragt Intl je Tag höchstens zweimal, nicht je Zeitpunkt', () => {
    const teile = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    try {
      const beginn = z('2024-06-11T00:00:00Z').getTime();
      for (let i = 1; i <= 5_000; i++) kalendertag(new Date(beginn + i * 1_001));
      expect(teile.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      teile.mockRestore();
    }
  });
});

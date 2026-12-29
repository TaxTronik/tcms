// Aufrufer (ADR 0001 §3.5): Dienst-Token und Akteurschlüssel gehören
// zusammen, und jeder Schlüssel bestätigt nur seine Akteursarten. Wer das Portal
// der kanzleikonsole übernimmt, hat dessen Token und Schlüssel, aber damit weder
// Kanzleipersonen noch den Systemakteur noch Endpunkte ohne Akteur. Geprüft wird
// jede Akteursart mit jedem Schlüssel und jedem Token über alle Fälle, dazu dass
// der Dienst abweist, bevor er die jti verbraucht oder die Datenbank anspricht.

import { AKTEUR_ARTEN, ENDPUNKTE, type AkteurArt, type AkteurClaims } from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import {
  MANDANT,
  PERSON,
  SCHLUESSEL_A,
  SCHLUESSEL_B,
  SCHLUESSEL_PORTAL,
  SYSTEM_ID,
  TENANT,
  TOKEN_ALT,
  TOKEN_NEU,
  TOKEN_PORTAL,
  aufbau,
  beispielPfad,
  bestaetigtSenden,
  json,
  neueJti,
  senden,
} from './hilfen';

const AUFRUFER = {
  kanzlei: { token: TOKEN_ALT, kid: 'kk-a', privat: SCHLUESSEL_A.privateKey },
  portal: { token: TOKEN_PORTAL, kid: 'kk-portal', privat: SCHLUESSEL_PORTAL.privateKey },
} as const;
type Name = keyof typeof AUFRUFER;
const NAMEN = Object.keys(AUFRUFER) as Name[];
const ERLAUBT: Record<Name, readonly AkteurArt[]> = {
  kanzlei: ['KANZLEI', 'SYSTEM'],
  portal: ['MANDANT'],
};

/** Je Art ein Endpunkt, der sie zulässt, und die Claims dazu. */
const JE_ART: Record<AkteurArt, { ziel: string; claims: Partial<AkteurClaims> }> = {
  KANZLEI: { ziel: '/v1/ich', claims: {} },
  MANDANT: {
    ziel: '/v1/ich',
    claims: { knd: 'MANDANT', rol: undefined, cli: { id: MANDANT, bt: false, hb: false } },
  },
  SYSTEM: {
    ziel: beispielPfad(ENDPUNKTE.nachrichtenOffenLesen.pfad),
    claims: { knd: 'SYSTEM', sub: SYSTEM_ID, rol: undefined, cli: undefined },
  },
};

function dienst() {
  return aufbau({
    routen: (r) =>
      r.endpunkt(ENDPUNKTE.nachrichtenOffenLesen, async () => ({ nachrichten: [] }) as never),
  });
}

function sende(t: ReturnType<typeof dienst>, art: AkteurArt, token: string, schluessel: Name) {
  const { kid, privat } = AUFRUFER[schluessel];
  const { ziel, claims } = JE_ART[art];
  return bestaetigtSenden(t.app, { ziel, claims, token, kid, privateKey: privat });
}

describe('Akteursart × Schlüssel × Dienst-Token', () => {
  for (const token of NAMEN) {
    for (const schluessel of NAMEN) {
      for (const art of AKTEUR_ARTEN) {
        const grund =
          token !== schluessel
            ? 'SCHLUESSEL_AUFRUFER'
            : ERLAUBT[schluessel].includes(art)
              ? null
              : 'SCHLUESSEL_AKTEURSART';
        it(`Token ${token}, Schlüssel ${schluessel}, ${art}: ${grund ?? 'zugelassen'}`, async () => {
          const t = dienst();
          const r = await sende(t, art, AUFRUFER[token].token, schluessel);
          if (grund === null) {
            expect(r.status).toBe(200);
            expect(t.jtiAufrufe).toHaveLength(1);
            expect(t.log[0]).toMatchObject({ stufe: 'info', aufrufer: token, akteurArt: art });
            return;
          }
          expect(r.status).toBe(403);
          expect(await json(r)).toEqual({ ok: false, fehler: { code: 'ZUGANG_NICHT_ZUGELASSEN' } });
          // Vor jeder Wirkung: keine jti verbraucht, keine Transaktion.
          expect(t.jtiAufrufe).toEqual([]);
          expect(t.tenants).toEqual([]);
          expect(t.log).toHaveLength(1);
          expect(t.log[0]).toMatchObject({
            stufe: 'warn',
            ereignis: 'anfrage',
            status: 403,
            fehler: 'ZUGANG_NICHT_ZUGELASSEN',
            grund,
            aufrufer: token,
            kid: AUFRUFER[schluessel].kid,
            akteurArt: art,
            tenantId: TENANT,
            akteurId: art === 'SYSTEM' ? SYSTEM_ID : PERSON,
          });
        });
      }
    }
  }

  it('Rotation: jedes Token der Kanzlei gilt mit jedem ihrer Schlüssel, nie mit dem des Portals', async () => {
    const t = dienst();
    for (const token of [TOKEN_ALT, TOKEN_NEU]) {
      for (const [kid, privateKey] of [
        ['kk-a', SCHLUESSEL_A.privateKey],
        ['kk-b', SCHLUESSEL_B.privateKey],
      ] as const) {
        const r = await bestaetigtSenden(t.app, { ziel: '/v1/ich', token, kid, privateKey });
        expect(r.status, kid).toBe(200);
      }
      expect((await sende(t, 'MANDANT', token, 'portal')).status).toBe(403);
    }
  });

  it('kid und Signatur zuerst: unbekannter kid und fremde Signatur bleiben das einheitliche 401', async () => {
    const t = dienst();
    const { privat } = AUFRUFER.portal;
    for (const [kid, grund] of [
      ['kk-unbekannt', 'KID_UNBEKANNT'],
      // Portalschlüssel unter dem kid der Kanzlei
      ['kk-a', 'SIGNATUR'],
    ] as const) {
      for (const token of [TOKEN_PORTAL, TOKEN_ALT]) {
        const r = await bestaetigtSenden(t.app, {
          ziel: '/v1/ich',
          token,
          kid,
          privateKey: privat,
        });
        expect(r.status, kid).toBe(401);
        expect(await json(r)).toEqual({ ok: false, fehler: { code: 'NICHT_AUTHENTIFIZIERT' } });
        expect(t.log.at(-1)).toMatchObject({ stufe: 'warn', grund });
      }
    }
    expect(t.jtiAufrufe).toEqual([]);
  });

  it('eine abgewiesene Bestätigung verbraucht ihre jti nicht für den richtigen Aufrufer', async () => {
    const t = dienst();
    const jti = neueJti();
    const { kid, privat } = AUFRUFER.kanzlei;
    const anfrage = { ziel: '/v1/ich', claims: { jti }, kid, privateKey: privat };
    expect((await bestaetigtSenden(t.app, { ...anfrage, token: TOKEN_PORTAL })).status).toBe(403);
    expect((await bestaetigtSenden(t.app, { ...anfrage, token: TOKEN_ALT })).status).toBe(200);
  });
});

describe('Endpunkte ohne Akteursbestätigung', () => {
  const health = (t: ReturnType<typeof dienst>, token: string) =>
    senden(t.app, { ziel: '/v1/health', headers: { authorization: `Bearer ${token}` } });

  it('stehen dem Dienst-Token der Kanzlei offen, nicht dem des Portals', async () => {
    const t = dienst();
    expect((await health(t, TOKEN_ALT)).status).toBe(200);
    expect(t.pings).toHaveLength(1);
    const r = await health(t, TOKEN_PORTAL);
    expect(r.status).toBe(403);
    expect(await json(r)).toEqual({ ok: false, fehler: { code: 'ZUGANG_NICHT_ZUGELASSEN' } });
    expect(t.pings).toHaveLength(1);
    expect(t.log.at(-1)).toMatchObject({
      stufe: 'warn',
      fehler: 'ZUGANG_NICHT_ZUGELASSEN',
      grund: 'NICHT_FUER_AUFRUFER',
      aufrufer: 'portal',
    });
  });

  it('das Portal wird vor dem ersten Body-Byte abgewiesen', async () => {
    const t = dienst();
    const r = await senden(t.app, {
      ziel: '/v1/health',
      headers: { authorization: `Bearer ${TOKEN_PORTAL}`, 'content-length': '10' },
    });
    expect(r.status).toBe(403);
    expect(r.headers.get('connection')).toBe('close');
  });
});

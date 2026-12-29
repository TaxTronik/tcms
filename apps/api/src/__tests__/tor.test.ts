// Tor vor den mandantenübergreifenden Listen (tor.ts): Zahl der laufenden und
// wartenden Anfragen, Reihenfolge, Wartezeit und Abbruch – ohne Zeitmessung und ohne
// Datenbank; der Dienst mit Transaktionen steht in tor.db.test.ts.

import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getRequestListener } from '@hono/node-server';
import { ENDPUNKT_LISTE, MandantenListeSchema } from '@tcms/contract';
import type { Tx } from '@tcms/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baueRoutentabelle } from '../app';
import { registriereAlle } from '../routen/index';
import type { Routen } from '../routen';
import { Ausgelastet, Tor } from '../tor';
import {
  DIENST_TOKENS,
  STAND,
  aufbau,
  bestaetigtSenden,
  bestaetigung,
  json,
  SCHLUESSEL,
  TEST_CODES,
} from './hilfen';

/** Aufgaben, die laufen, bis der Test sie beendet. */
function werkbank() {
  const laufend: string[] = [];
  const beende = new Map<string, () => void>();
  const aufgabe = (name: string) => () => {
    laufend.push(name);
    return new Promise<string>((resolve) =>
      beende.set(name, () => {
        laufend.splice(laufend.indexOf(name), 1);
        resolve(name);
      }),
    );
  };
  return { laufend, aufgabe, beende: (name: string) => beende.get(name)!() };
}
const KONFIGURATION = {
  dienstTokens: DIENST_TOKENS,
  akteurSchluessel: SCHLUESSEL,
  version: '0.1.0',
  vertragsstand: STAND,
};
const NIE = new AbortController().signal;
/** Lässt alle bereits ausgelösten Fortsetzungen laufen. */
const ruhe = () => new Promise((r) => setImmediate(r));

afterEach(() => vi.useRealTimers());

describe('Tor', () => {
  it('lässt höchstens die erlaubte Zahl zugleich laufen, die übrigen der Reihe nach', async () => {
    const tor = new Tor({ gleichzeitig: 2, wartende: 2, wartezeitMs: 60_000 });
    const { laufend, aufgabe, beende } = werkbank();
    const alle = ['a', 'b', 'c', 'd'].map((n) => tor.durch(NIE, aufgabe(n)));
    await ruhe();
    expect(laufend).toEqual(['a', 'b']);
    await expect(tor.durch(NIE, aufgabe('e'))).rejects.toMatchObject({
      code: 'ZEITLIMIT',
      ursache: 'TOR_VOLL',
    });
    beende('b');
    await ruhe();
    expect(laufend).toEqual(['a', 'c']);
    beende('a');
    await ruhe();
    expect(laufend).toEqual(['c', 'd']);
    beende('c');
    beende('d');
    await expect(Promise.all(alle)).resolves.toEqual(['a', 'b', 'c', 'd']);
    // Danach sind alle Plätze wieder frei.
    const neu = ['f', 'g'].map((n) => tor.durch(NIE, aufgabe(n)));
    await ruhe();
    expect(laufend).toEqual(['f', 'g']);
    beende('f');
    beende('g');
    await Promise.all(neu);
  });

  it('gibt den Platz auch nach einem Fehler weiter', async () => {
    const tor = new Tor({ gleichzeitig: 1, wartende: 1, wartezeitMs: 60_000 });
    const fehler = new Error('Lesen gescheitert');
    const erste = tor.durch(NIE, () => Promise.reject(fehler));
    const zweite = tor.durch(NIE, async () => 'zweite');
    await expect(erste).rejects.toBe(fehler);
    await expect(zweite).resolves.toBe('zweite');
  });

  it('weist nach der Wartezeit ab und gibt den Warteplatz frei', async () => {
    vi.useFakeTimers();
    const tor = new Tor({ gleichzeitig: 1, wartende: 1, wartezeitMs: 1_000 });
    const { laufend, aufgabe, beende } = werkbank();
    const a = tor.durch(NIE, aufgabe('a'));
    const b = tor.durch(NIE, aufgabe('b')).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    const abgewiesen = await b;
    expect(abgewiesen).toBeInstanceOf(Ausgelastet);
    expect(abgewiesen).toMatchObject({ code: 'ZEITLIMIT', ursache: 'TOR_WARTEZEIT' });
    const c = tor.durch(NIE, aufgabe('c'));
    beende('a');
    await a;
    await vi.advanceTimersByTimeAsync(0);
    expect(laufend).toEqual(['c']);
    // Die Frist gilt nur für das Warten, nicht für die laufende Aufgabe.
    await vi.advanceTimersByTimeAsync(5_000);
    beende('c');
    await expect(c).resolves.toBe('c');
  });

  it('bricht der Aufrufer ab, wird sein Warteplatz frei', async () => {
    const tor = new Tor({ gleichzeitig: 1, wartende: 1, wartezeitMs: 60_000 });
    const { laufend, aufgabe, beende } = werkbank();
    const a = tor.durch(NIE, aufgabe('a'));
    const abbruch = new AbortController();
    const grund = new Error('Verbindung beendet');
    const b = tor.durch(abbruch.signal, aufgabe('b'));
    abbruch.abort(grund);
    await expect(b).rejects.toBe(grund);
    const c = tor.durch(NIE, aufgabe('c'));
    beende('a');
    await a;
    await ruhe();
    expect(laufend).toEqual(['c']);
    beende('c');
    await c;
    // Schon beendet, bevor sie an die Reihe kommt: läuft gar nicht erst.
    await expect(tor.durch(abbruch.signal, aufgabe('d'))).rejects.toBe(grund);
    expect(laufend).toEqual([]);
  });
});

describe('Dienst: mandantenübergreifende Listen am Tor', () => {
  it('jeder Endpunkt mit einer Mandantenliste läuft durch das Tor, kein anderer', () => {
    const tabelle = baueRoutentabelle<Tx>(
      {
        konfiguration: KONFIGURATION,
        daten: { mitTenant: () => Promise.reject(), ping: async () => undefined },
        routen: (r) => registriereAlle(r, { codes: TEST_CODES }),
        register: ENDPUNKT_LISTE,
      },
      { schreibe: () => undefined },
    );
    const amTor = tabelle.eintraege().filter((r) => r.mandantenListe);
    expect(amTor.map((r) => r.endpunkt!.name).sort()).toEqual([
      'arbeitskorbLesen',
      'portfolioLesen',
    ]);
  });

  const LISTE = { methode: 'POST', ziel: '/v1/liste', body: JSON.stringify({ mandantIds: [] }) };

  /** App mit einer langen Liste und einer kleinen Anfrage; `offen` zählt die Transaktionen. */
  function dienst() {
    const bank = werkbank();
    let nr = 0;
    let offen = 0;
    const abbrueche: AbortSignal[] = [];
    const t = aufbau({
      konfiguration: {
        ...KONFIGURATION,
        tor: { gleichzeitig: 1, wartende: 1, wartezeitMs: 60_000 },
      },
      daten: {
        mitTenant: async (_, fn) => {
          offen++;
          try {
            return await fn({});
          } finally {
            offen--;
          }
        },
        ping: async () => undefined,
      },
      routen: (r: Routen<unknown>) => {
        r.route({
          methode: 'POST',
          pfad: '/v1/liste',
          body: MandantenListeSchema,
          handler: ({ abbruch }) => {
            abbrueche.push(abbruch);
            return Promise.race([
              bank.aufgabe(`liste${++nr}`)(),
              new Promise((_, reject) =>
                abbruch.addEventListener('abort', () => reject(abbruch.reason)),
              ),
            ]);
          },
        });
        r.route({ methode: 'GET', pfad: '/v1/klein', handler: async () => 'klein' });
      },
    });
    return { ...t, bank, offen: () => offen, abbrueche };
  }
  it('voll: 503 ZEITLIMIT mit Retry-After; Wartende halten keine Transaktion', async () => {
    const t = dienst();
    const erste = bestaetigtSenden(t.app, LISTE);
    const zweite = bestaetigtSenden(t.app, LISTE);
    await vi.waitFor(() => expect(t.bank.laufend).toEqual(['liste1']));
    const dritte = await bestaetigtSenden(t.app, LISTE);
    expect(dritte.status).toBe(503);
    expect(dritte.headers.get('retry-after')).toBe('6');
    expect((await json(dritte))['fehler']).toEqual({
      code: 'ZEITLIMIT',
      meldung: expect.stringContaining('erneut versuchen') as string,
    });
    expect(t.log.at(-1)).toMatchObject({ status: 503, fehler: 'ZEITLIMIT', grund: 'TOR_VOLL' });
    // Kleine Anfragen gehen am Tor vorbei.
    expect(t.offen()).toBe(1);
    expect((await bestaetigtSenden(t.app, { ziel: '/v1/klein' })).status).toBe(200);
    t.bank.beende('liste1');
    expect((await erste).status).toBe(200);
    await vi.waitFor(() => expect(t.bank.laufend).toEqual(['liste2']));
    t.bank.beende('liste2');
    expect((await zweite).status).toBe(200);
    expect(t.log.filter((z) => 'torMs' in z)).toHaveLength(2);
  });

  it('die Prüfungen davor gelten unverändert: ohne gültige Anfrage kein Platz am Tor', async () => {
    const t = dienst();
    const laeuft = [bestaetigtSenden(t.app, LISTE), bestaetigtSenden(t.app, LISTE)];
    await vi.waitFor(() => expect(t.bank.laufend).toEqual(['liste1']));
    expect((await bestaetigtSenden(t.app, { ...LISTE, token: 'x'.repeat(40) })).status).toBe(401);
    expect((await bestaetigtSenden(t.app, { ...LISTE, body: '{"mandantIds":1}' })).status).toBe(
      400,
    );
    t.bank.beende('liste1');
    await vi.waitFor(() => expect(t.bank.laufend).toEqual(['liste2']));
    t.bank.beende('liste2');
    for (const r of await Promise.all(laeuft)) expect(r.status).toBe(200);
  });

  it('beendet der Aufrufer die Verbindung, endet auch die laufende Liste', async () => {
    const t = dienst();
    const server: Server = createServer(getRequestListener(t.app.fetch));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const { headers } = bestaetigung(LISTE);
      const anfrage = request({
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: LISTE.ziel,
        headers: { ...headers, 'content-length': String(LISTE.body.length) },
      });
      anfrage.on('error', () => undefined);
      anfrage.end(LISTE.body);
      await vi.waitFor(() => expect(t.bank.laufend).toEqual(['liste1']));
      const zweite = bestaetigtSenden(t.app, LISTE);
      anfrage.destroy();
      await vi.waitFor(() => expect(t.bank.laufend).toContain('liste2'));
      expect(t.abbrueche[0]!.aborted).toBe(true);
      expect(t.abbrueche[1]!.aborted).toBe(false);
      expect(t.offen()).toBe(1);
      t.bank.beende('liste2');
      expect((await zweite).status).toBe(200);
      expect(t.log.filter((z) => z['grund'] === 'CLIENT_ABBRUCH')).toHaveLength(1);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

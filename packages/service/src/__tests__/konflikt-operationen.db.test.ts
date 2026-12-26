// =============================================================================
// Datenbankkonflikt in einer echten Operation → KONFLIKT (DB_TESTS=1, TS-05):
// Eine zweite Sitzung hält die Audit-Sperre des Tenants (die jede Operation zuletzt
// nimmt) und verlangt danach die Zeile, die die Operation schon hält. PostgreSQL
// bricht die zuerst wartende Operation mit 40P01 ab. Je Bereich, der diese Abbildung
// nicht selbst vornimmt, eine Operation: Der Dienstkern bildet den Fehler für alle ab.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { DienstFehler } from '@tcms/contract';
import { AUDIT_SPERRE, tenantSperre, type PrismaClient, type Tx } from '@tcms/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setzeKontaktRollen } from '../bereiche/lesepfade/kontakte';
import { setzeMandantAnker } from '../bereiche/lesepfade/mandant';
import {
  gibBeschreibungZurReview,
  legeBeschreibungsversionAn,
} from '../bereiche/programm-beschreibung/beschreibung';
import { fordereFreigabeCodeAn } from '../bereiche/programm-beschreibung/freigaben';
import {
  bestaetigeNachrichtZustellung,
  legeNachrichtAn,
} from '../bereiche/programm-beschreibung/nachrichten';
import { richteEin } from '../bereiche/programm-beschreibung/testprogramm';
import {
  baueWelt,
  btA,
  im,
  imSystem,
  inWelt,
  kontakt,
  system,
  zweiteVerbindung,
  type Welt,
} from '../bereiche/programm-beschreibung/testwelt';
import { STAND_GEAENDERT } from '../kern/konflikt';
import { bisBlockiertDurch, halteOffen } from './sperr-hilfen';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Verklemmung in einer Operation → KONFLIKT (Service, PostgreSQL)', () => {
  let w: Welt;
  let zweite: PrismaClient;
  let programmId = '';

  beforeAll(async () => {
    zweite = zweiteVerbindung();
    w = await baueWelt();
    programmId = await richteEin(w);
  });
  afterAll(async () => {
    await zweite?.$disconnect();
  });

  /**
   * Verklemmt `operation` mit einer Sitzung, die danach `zeile` sperrt, und liefert ihren
   * Fehler. Die Datenbank prüft eine Sekunde nach Beginn des Wartens: Schließt sich der
   * Kreis erst danach (überlasteter Rechner), trifft es die andere Sitzung – neuer Versuch.
   * Die Operation steht deshalb in `nurVerklemmt`.
   */
  async function verklemme(
    operation: () => Promise<unknown>,
    zeile: (tx: Tx) => Promise<unknown>,
  ): Promise<unknown> {
    for (let versuch = 0; versuch < 5; versuch += 1) {
      const halter = await halteOffen({
        tenantId: w.tenantId,
        client: zweite,
        halte: (tx) => tenantSperre(tx, AUDIT_SPERRE),
        danach: zeile,
      });
      const lauf = operation().then(
        () => null,
        (e: unknown) => e,
      );
      try {
        await bisBlockiertDurch(w.tenantId, halter.pid);
      } finally {
        halter.loslassen();
      }
      const fehler = await lauf;
      if ((await halter.ende).status === 'fulfilled') return fehler;
    }
    throw new Error('Keine Verklemmung zulasten der Operation erreicht');
  }

  /**
   * Rollt eine Operation zurück, die nicht abgebrochen wurde: Festgeschrieben fände der
   * neue Versuch einen anderen Stand vor (Entwurf schon angelegt, Nachricht schon
   * zugestellt), endete vor der Sperre, und niemand wartete mehr.
   */
  const nurVerklemmt =
    <C>(operation: (ctx: C) => Promise<unknown>) =>
    async (ctx: C): Promise<never> => {
      await operation(ctx);
      throw new Error('Operation wurde nicht abgebrochen');
    };

  function erwarteKonflikt(e: unknown): void {
    expect(e).toBeInstanceOf(DienstFehler);
    expect([(e as DienstFehler).code, (e as DienstFehler).message]).toEqual([
      'KONFLIKT',
      STAND_GEAENDERT,
    ]);
  }

  const mandantZeile = (tx: Tx) =>
    tx.$queryRaw`SELECT id FROM "Mandant" WHERE id = ${w.mandantA}::uuid FOR UPDATE`;

  it('Beschreibung: Version anlegen und zur Review geben', async () => {
    erwarteKonflikt(
      await verklemme(
        () =>
          im(
            btA(w),
            nurVerklemmt((ctx) => legeBeschreibungsversionAn(ctx, { mandantId: w.mandantA })),
          ),
        (tx) => tx.$queryRaw`SELECT id FROM "TcmsProgramm" WHERE id = ${programmId} FOR UPDATE`,
      ),
    );
    // Vollständig zurückgerollt: Derselbe Aufruf gelingt danach.
    const v = await im(btA(w), (ctx) => legeBeschreibungsversionAn(ctx, { mandantId: w.mandantA }));
    erwarteKonflikt(
      await verklemme(
        () =>
          im(
            btA(w),
            nurVerklemmt((ctx) =>
              gibBeschreibungZurReview(ctx, { mandantId: w.mandantA, versionId: v.versionId }),
            ),
          ),
        (tx) =>
          tx.$queryRaw`SELECT id FROM "BeschreibungVersion" WHERE id = ${v.versionId} FOR UPDATE`,
      ),
    );
  });

  it('Freigabe im Portal: Code anfordern', async () => {
    const f = await inWelt(w, (tx) =>
      tx.freigabe.create({
        data: {
          programmId,
          art: 'RISIKOAKZEPTANZ',
          refId: randomUUID(),
          titel: 'Risikoakzeptanz EC-UST-01',
          angefordertVon: w.bt,
          empfaengerId: w.gv,
        },
      }),
    );
    erwarteKonflikt(
      await verklemme(
        () =>
          im(
            kontakt(w, w.gv, w.mandantA),
            nurVerklemmt((ctx) =>
              fordereFreigabeCodeAn(ctx, { mandantId: w.mandantA, freigabeId: f.id }),
            ),
          ),
        (tx) => tx.$queryRaw`SELECT id FROM "Freigabe" WHERE id = ${f.id} FOR UPDATE`,
      ),
    );
  });

  it('Systemakteur: Zustellung melden', async () => {
    const id = await inWelt(w, (tx) =>
      legeNachrichtAn(tx, {
        mandantId: w.mandantA,
        empfaengerId: w.gv,
        zweck: 'FREIGABE_ANGEFORDERT',
        daten: { freigabeId: 'ckfreigabe0000000000000y', art: 'ZIELE', titel: 'Z', version: null },
        betreff: 'Freigabe angefordert',
        text: 'Text',
      }),
    );
    erwarteKonflikt(
      await verklemme(
        () =>
          imSystem(
            system(w),
            nurVerklemmt((ctx) => bestaetigeNachrichtZustellung(ctx, { nachrichtId: id })),
          ),
        (tx) => tx.$queryRaw`SELECT id FROM "Nachricht" WHERE id = ${id} FOR UPDATE`,
      ),
    );
    // Die Nachricht ist weiter offen, die nächste Meldung gelingt.
    await imSystem(system(w), (ctx) => bestaetigeNachrichtZustellung(ctx, { nachrichtId: id }));
  });

  it('Rollenpflege und Stammdaten des Mandanten', async () => {
    erwarteKonflikt(
      await verklemme(
        () =>
          im(
            btA(w),
            nurVerklemmt((ctx) =>
              setzeKontaktRollen(ctx, {
                mandantId: w.mandantA,
                kontaktId: w.ma,
                rollen: [],
                funktion: null,
              }),
            ),
          ),
        mandantZeile,
      ),
    );
    erwarteKonflikt(
      await verklemme(
        () =>
          im(
            btA(w),
            nurVerklemmt((ctx) =>
              setzeMandantAnker(ctx, {
                mandantId: w.mandantA,
                name: 'Testmandant A geändert GmbH',
                rechtsform: 'KapG',
                datevNr: null,
              }),
            ),
          ),
        mandantZeile,
      ),
    );
  });
});

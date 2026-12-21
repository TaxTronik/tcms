// =============================================================================
// Wirksamkeitszeitraum fortsetzen (Befund 19): Der Zeitraum entsteht mit
// Version 1; ohne Fortsetzung endet mit ihm auch die Planung. Die Operation
// verlängert das Ende und plant die aktiven Kontrollen für den neuen Abschnitt.
// =============================================================================

import {
  DienstFehler,
  WirksamkeitszeitraumFortsetzenSchema,
  type WirksamkeitszeitraumFortgesetzt,
  type WirksamkeitszeitraumFortsetzen,
} from '@tcms/contract';
import { addTage, fmtDatum, isoDatum } from '@tcms/domain';
import { mitAudit, type Protokoll } from '../../audit';
import { MAX_ZEITRAUM_TAGE } from '../../kern/planung';
import { ZEITRAUM_FORTGESETZT } from '../../kern/rueckrechnung';
import { heuteDatum, tagAlsDatum } from '../../kern/zeit';
import type { DienstKontext } from '../../kontext';
import {
  kanonisch,
  konflikt,
  konfliktSicher,
  programmUnterSperre,
  pruefeBearbeiten,
  pruefeEingabe,
  sperreKontrollen,
} from './gemeinsam';
import { aktuelleRisikenDerKontrolle, effektiveFrequenz, planeDurchfuehrungenNeu } from './planung';

function ungueltig(meldung: string): DienstFehler {
  return new DienstFehler('UNGUELTIG', meldung, { wirksamBis: [meldung] });
}

/**
 * Verlängert den Wirksamkeitszeitraum vom gesehenen Ende `bisher` bis
 * `wirksamBis` (höchstens drei Jahre je Fortsetzung); der Beginn bleibt. Jede
 * aktive Kontrolle wird mit ihrer geltenden Frequenz ab dem Tag nach dem
 * bisherigen Ende geplant. Liegt es schon zurück, entstehen auch die
 * verstrichenen Perioden, fällig ab heute plus Frist (`geplanteDurchfuehrung`) –
 * so bleibt die Zeit ohne Planung nicht ungeprüft.
 */
export async function wirksamkeitszeitraumFortsetzen(
  ctx: DienstKontext,
  eingabe: WirksamkeitszeitraumFortsetzen,
): Promise<WirksamkeitszeitraumFortgesetzt> {
  const e = pruefeEingabe(WirksamkeitszeitraumFortsetzenSchema, eingabe);
  const mandantId = kanonisch(e.mandantId);
  pruefeBearbeiten(ctx.akteur, mandantId);
  const bisher = tagAlsDatum(e.bisher);
  const bis = tagAlsDatum(e.wirksamBis);
  if (bis <= bisher)
    throw ungueltig(`Das neue Ende liegt nach dem bisherigen (${fmtDatum(bisher)}).`);
  if (bis > addTage(bisher, MAX_ZEITRAUM_TAGE))
    throw ungueltig('Der Wirksamkeitszeitraum lässt sich um höchstens drei Jahre fortsetzen.');
  return konfliktSicher(() =>
    mitAudit(ctx, async (tx) => {
      const programm = await programmUnterSperre(
        tx,
        mandantId,
        'Den Wirksamkeitszeitraum legt bis zur Anlage von Version 1 der Einrichtungsassistent fest.',
      );
      const { wirksamAb, wirksamBis } = programm;
      if (!wirksamAb || !wirksamBis) throw konflikt('Es ist kein Wirksamkeitszeitraum festgelegt.');
      // TS-05: nur von dem Ende aus, das die Person gesehen hat.
      if (wirksamBis.getTime() !== bisher.getTime()) {
        throw konflikt(
          `Der Wirksamkeitszeitraum endet inzwischen am ${fmtDatum(wirksamBis)}. Bitte neu laden.`,
        );
      }
      // Sperrordnung: Programm → Kontrollen → Durchführungen (je Kontrolle in der Planung).
      const refs = await tx.kontrolle.findMany({
        where: { programmId: programm.id },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      await sperreKontrollen(
        tx,
        programm.id,
        refs.map((k) => k.id),
      );
      const zeitpunkt = ctx.uhr.jetzt();
      const heute = heuteDatum(ctx.uhr);
      const kontrollen = await tx.kontrolle.findMany({
        where: {
          programmId: programm.id,
          OR: [{ entfallenAb: null }, { entfallenAb: { gt: zeitpunkt } }],
        },
        include: {
          staende: { where: { gueltigBis: null }, orderBy: [{ version: 'asc' }, { id: 'asc' }] },
        },
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
      });
      await tx.tcmsProgramm.update({ where: { id: programm.id }, data: { wirksamBis: bis } });

      const abschnittAb = addTage(wirksamBis, 1);
      const neuplanungen: WirksamkeitszeitraumFortgesetzt['neuplanungen'] = [];
      for (const k of kontrollen) {
        const stand = k.staende[0];
        if (!stand) continue;
        const { frequenz } = effektiveFrequenz(
          stand,
          await aktuelleRisikenDerKontrolle(tx, k.id, zeitpunkt),
          programm.erklaerungsTurnus,
        );
        const neuplanung = await planeDurchfuehrungenNeu(tx, {
          programmId: programm.id,
          kontrolleId: k.id,
          code: k.code,
          standId: stand.id,
          faelligNachTagen: stand.faelligNachTagen,
          turnusVorher: frequenz.turnus,
          turnusNachher: frequenz.turnus,
          heute,
          zeitpunkt,
          // Eine erst nach dem bisherigen Ende angelegte Kontrolle ab ihrer Anlage.
          abschnittAb: k.aktivAb > abschnittAb ? tagAlsDatum(isoDatum(k.aktivAb)) : abschnittAb,
        });
        if (neuplanung) neuplanungen.push(neuplanung);
      }
      const protokoll: Protokoll[] = [
        {
          aktion: ZEITRAUM_FORTGESETZT,
          objektTyp: 'TcmsProgramm',
          objektId: programm.id,
          programmId: programm.id,
          detail: {
            wirksamAb: isoDatum(wirksamAb),
            bisher: e.bisher,
            neu: e.wirksamBis,
            kontrollen: neuplanungen.length,
            durchfuehrungen: neuplanungen.reduce((n, x) => n + x.angelegt.length, 0),
          },
        },
        ...neuplanungen.map((x) => ({
          aktion: 'tcms.kontrolle.neu_geplant',
          objektTyp: 'Kontrolle',
          objektId: x.kontrolleId,
          programmId: programm.id,
          detail: { ...x, anlass: 'Wirksamkeitszeitraum fortgesetzt' },
        })),
      ];
      return {
        wert: {
          programmId: programm.id,
          wirksamAb: isoDatum(wirksamAb),
          bisher: e.bisher,
          wirksamBis: e.wirksamBis,
          neuplanungen,
        },
        protokoll,
      };
    }),
  );
}

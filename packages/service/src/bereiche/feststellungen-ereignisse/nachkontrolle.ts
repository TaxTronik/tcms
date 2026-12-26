// =============================================================================
// Nachkontrolle einer Feststellung mit ihren Nachträgen laden; die Regel steht
// einmal in `nachkontrolleLage` (@tcms/domain). Schließen und neue
// Nachkontrolle (feststellungen.ts) rechnen mit dem gespeicherten Status, das
// Detail (feststellungen-lesen.ts) mit dem Stand zum Stichtag (`zum`).
// =============================================================================

import type { Prisma, Tx } from '@tcms/db';
import {
  nachkontrolleLage,
  statusAm,
  type NachkontrolleLage,
  type NachkontrolleZeile,
} from '@tcms/domain';
import { massnahmenZurNachkontrolle } from '../../kern/rueckrechnung';
import { pruefrundenZumStand } from '../../kern/rueckrechnung-durchfuehrung';

type Durchfuehrung = Prisma.DurchfuehrungGetPayload<object>;

interface Massnahme {
  createdAt: Date;
  status: 'OFFEN' | 'ERLEDIGT';
  erledigtAm: Date | null;
}

export async function ladeNachkontrolleLage(
  tx: Tx,
  nk: Durchfuehrung,
  massnahmen: readonly Massnahme[],
  zum?: { stand: Date; ende: Date; historisch: boolean },
): Promise<NachkontrolleLage & { nachtrag: { id: string; periodeLabel: string } | null }> {
  // Ein Nachtrag übernimmt Kontrolle und Periode seines Originals: eine Abfrage für alle Stufen.
  const nachtraege = await tx.durchfuehrung.findMany({
    where: {
      kontrolleId: nk.kontrolleId,
      periodeVon: nk.periodeVon,
      nachtragZuId: { not: null },
      ...(zum ? { createdAt: { lte: zum.ende } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const [kontrolle = nk, ...korrekturen] = zum
    ? await pruefrundenZumStand(tx, [nk, ...nachtraege], zum)
    : [nk, ...nachtraege];
  const zeile = (d: Durchfuehrung): NachkontrolleZeile => ({
    id: d.id,
    nachtragZuId: d.nachtragZuId,
    status: zum ? statusAm(d, zum.stand) : d.status,
    gegengezeichnetVon: d.gegengezeichnetVon,
    eingereichtAm: d.eingereichtAm,
    abgeschlossenAm: d.abgeschlossenAm,
    angelegtAm: d.createdAt,
  });
  const lage = nachkontrolleLage(
    zeile(kontrolle),
    korrekturen.map(zeile),
    zum
      ? massnahmenZurNachkontrolle(massnahmen, zum.ende)
      : massnahmen.map((m) => ({ angelegtAm: m.createdAt, erledigtAm: m.erledigtAm })),
  );
  const nachtrag = nachtraege.find((n) => n.id === lage.massgeblichId && n.id !== nk.id);
  return {
    ...lage,
    nachtrag: nachtrag ? { id: nachtrag.id, periodeLabel: nachtrag.periodeLabel } : null,
  };
}

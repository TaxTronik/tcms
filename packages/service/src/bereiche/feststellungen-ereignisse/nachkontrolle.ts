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
import { massnahmeErledigtAm } from '../../kern/rueckrechnung';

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
  zum?: { stand: Date; ende: Date },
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
  const zeile = (d: Durchfuehrung): NachkontrolleZeile => ({
    id: d.id,
    nachtragZuId: d.nachtragZuId,
    status: zum ? statusAm(d, zum.stand) : d.status,
    gegengezeichnetVon: d.gegengezeichnetVon,
    eingereichtAm: d.eingereichtAm,
    angelegtAm: d.createdAt,
  });
  const lage = nachkontrolleLage(
    zeile(nk),
    nachtraege.map(zeile),
    massnahmen
      .filter((m) => !zum || m.createdAt.getTime() <= zum.ende.getTime())
      .map((m) => ({
        angelegtAm: m.createdAt,
        erledigtAm: !zum || massnahmeErledigtAm(m, zum.ende) ? m.erledigtAm : null,
      })),
  );
  const nachtrag = nachtraege.find((n) => n.id === lage.massgeblichId && n.id !== nk.id);
  return {
    ...lage,
    nachtrag: nachtrag ? { id: nachtrag.id, periodeLabel: nachtrag.periodeLabel } : null,
  };
}

'use server';

import { redirect } from 'next/navigation';
import { wirksamkeitszeitraumFortsetzen } from '@tcms/service';
import { aktualisiereMandant } from '../aktion';
import type { Ergebnis } from '../ergebnis';
import { ausHistorischemStand } from '../formular';
import { feld, fuehreAus } from '../risiken-kontrollen-aufruf';
import { NUR_AKTUELL } from '../seite';

// =============================================================================
// Wirksamkeitszeitraum (Programmübersicht): dünne Hülle um @tcms/service.
// Rechte, Grenzen, Sperren und Neuplanung liegen im Service.
// =============================================================================

export async function setzeZeitraumFort(_prev: Ergebnis, fd: FormData): Promise<Ergebnis> {
  if (ausHistorischemStand(fd)) return { fehler: NUR_AKTUELL };
  const mandantId = feld(fd, 'mandantId');
  const r = await fuehreAus(
    mandantId,
    (ctx) =>
      wirksamkeitszeitraumFortsetzen(ctx, {
        mandantId,
        bisher: feld(fd, 'bisher'),
        wirksamBis: feld(fd, 'wirksamBis'),
      }),
    {
      ungueltig: 'Bitte ein neues Ende als Datum angeben.',
      nichtGefunden: 'Tax-CMS nicht gefunden.',
    },
  );
  if ('fehler' in r) return r;
  aktualisiereMandant(mandantId);
  const { wirksamBis, neuplanungen } = r.wert;
  const q = new URLSearchParams({
    fortgesetzt: wirksamBis,
    kontrollen: String(neuplanungen.length),
    durchfuehrungen: String(neuplanungen.reduce((n, x) => n + x.angelegt.length, 0)),
  });
  redirect(`/staff/clients/${mandantId}/tcms?${q}#wirksamkeitszeitraum`);
}

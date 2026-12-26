// =============================================================================
// Anträge auf Verwerfen einer Feststellung im Arbeitskorb (DB_TESTS=1): Der Korb
// zeigt sie nur Personen, die bestätigen dürfen – dieselbe Regel wie
// `bestaetigeFeststellungVerwerfen` (`kannVerwerfenBestaetigen`): zweite Person,
// bei nicht ausgeschlossener Steuerwirkung mit Würdigungsrecht.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ArbeitskorbAntwortSchema, type Akteur, type MandantenListe } from '@tcms/contract';
import { bestaetigeFeststellungVerwerfen } from '../feststellungen-ereignisse/feststellungen';
import {
  akteure,
  baueWelt,
  fehlerVon,
  im,
  inTenant,
  kanzlei,
  neueFeststellung,
  neueMassnahme,
  type Welt,
} from '../feststellungen-ereignisse/testwelt';
import { ladeArbeitskorb } from './arbeitskorb';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Feststellung verwerfen im Arbeitskorb (Service, PostgreSQL)', () => {
  let w: Welt;
  let A: ReturnType<typeof akteure>;

  beforeAll(async () => {
    w = await baueWelt();
    A = akteure(w);
  });

  /** Verwerfen-Anträge im Arbeitskorb; Zuständigkeit für den Mandanten wie im Akteur. */
  async function korb(a: Akteur) {
    if (a.art !== 'KANZLEI') throw new Error('nur Kanzleipersonen');
    const liste: MandantenListe = {
      mandantIds: [w.mandant, w.fremd],
      bt: a.mandant?.zustaendigBerufstraeger ? [w.mandant] : [],
      hb: a.mandant?.hauptbearbeitung ? [w.mandant] : [],
    };
    const k = await im({ ...a, mandant: null }, (ctx) => ladeArbeitskorb(ctx, liste));
    expect(ArbeitskorbAntwortSchema.parse(k)).toEqual(k);
    return k.vierAugen.filter((v) => v.art === 'VERWERFEN').map((v) => v.objektId);
  }

  it.each(['JA', 'UNKLAR', 'NEIN'] as const)(
    'Auswirkung %s: Eintrag genau bei den Zuständigen, deren Bestätigung nicht am Recht scheitert',
    async (auswirkung) => {
      const f = await neueFeststellung(w, { auswirkung, verwerfenBeantragtVon: w.p.leser });
      const mitWuerdigung = [
        A.zbt,
        kanzlei(w.tenant, randomUUID(), w.mandant, { admin: true, bt: true, hb: true }),
      ];
      const ohneWuerdigung = [
        A.hb,
        // Berufsträger bzw. Kanzleileitung allein genügt für die Hauptbearbeitung nicht.
        kanzlei(w.tenant, randomUUID(), w.mandant, { bt: true, hb: true }),
        kanzlei(w.tenant, randomUUID(), w.mandant, { admin: true, hb: true }),
      ];
      const antragsteller = kanzlei(w.tenant, w.p.leser, w.mandant, { bt: true, zustaendig: true });
      const zeigt = async (a: Akteur) => (await korb(a)).includes(f.id);
      for (const a of mitWuerdigung) expect(await zeigt(a), a.id).toBe(true);
      for (const a of ohneWuerdigung) expect(await zeigt(a), a.id).toBe(auswirkung === 'NEIN');
      expect(await zeigt(antragsteller)).toBe(false);
      expect(await zeigt(A.leser)).toBe(false);

      // Gegenprobe: Mit fremder Antragskennung scheitert die Operation erst nach dem Recht.
      for (const a of [...mitWuerdigung, ...ohneWuerdigung, antragsteller]) {
        const fehler = await fehlerVon(
          im(a, (ctx) =>
            bestaetigeFeststellungVerwerfen(ctx, {
              mandantId: w.mandant,
              feststellungId: f.id,
              antragId: randomUUID(),
              auswirkung,
            }),
          ),
        );
        expect(fehler.code === 'KONFLIKT', a.id).toBe(await zeigt(a));
      }
    },
  );

  it('offene Maßnahme: Der Antrag bleibt bei der zweiten Person stehen (sie kann ihn ablehnen)', async () => {
    const f = await neueFeststellung(w, { auswirkung: 'JA', verwerfenBeantragtVon: w.p.hb });
    await neueMassnahme(w, f.id, w.p.hb);
    expect(await korb(A.zbt)).toContain(f.id);
  });

  it('entschiedene Anträge stehen nicht mehr im Arbeitskorb', async () => {
    const f = await neueFeststellung(w, { auswirkung: 'JA', verwerfenBeantragtVon: w.p.hb });
    expect(await korb(A.zbt)).toContain(f.id);
    await inTenant(w, (tx) =>
      tx.feststellung.update({
        where: { id: f.id },
        data: { status: 'VERWORFEN', verwerfenBestaetigtVon: w.p.zbt },
      }),
    );
    expect(await korb(A.zbt)).not.toContain(f.id);
  });
});

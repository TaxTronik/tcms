import 'server-only';
import type { BeschreibungVersionView, BeschreibungView } from '@tcms/contract';
import { ladeBeschreibung } from '@tcms/service';
import type { BausteinSatz, Snapshot } from '@/components/beschreibung/typen';
import { zustaendigkeit } from './demo';
import { datum, datumOder, liesImDienst, type MitDatum } from './lesezugriff';

// =============================================================================
// CMS-Beschreibung der Demo: liest über den Service-Lader `ladeBeschreibung`
// (Status zum Stichtag, letzte Bearbeitung, Snapshot-Prüfung, lebende
// Bausteine berechnet der Service) und bildet die Antwort für die Seiten ab
// (ISO-Strings → Date). Die Zuständigkeit für den Baustein VERANTWORTUNG
// übergibt die Demo wie die kanzleikonsole.
// =============================================================================

export { normalisiereAbschnitte } from '@tcms/service';

type Freigabe = BeschreibungView['freigaben'][number];

export type VersionRoh = Omit<
  MitDatum<
    BeschreibungVersionView,
    'createdAt' | 'reviewAngefordertAm' | 'reviewAm' | 'freigabeAngefordertAm' | 'freigegebenAm'
  >,
  'snapshot'
> & { snapshot: Snapshot | null };

export type FreigabeRoh = MitDatum<
  Omit<Freigabe, 'codeStatus' | 'zustellung'>,
  'angefordertAm' | 'codeAblauf' | 'erledigtAm'
> & { hatCode: boolean };

export interface BeschreibungsDaten {
  versionen: VersionRoh[];
  freigaben: FreigabeRoh[];
  zurueckweisungen: MitDatum<BeschreibungView['zurueckweisungen'][number], 'at'>[];
  bausteine: BausteinSatz | null;
}

function abbilden(v: BeschreibungView): BeschreibungsDaten {
  return {
    versionen: v.versionen.map((x) => ({
      ...x,
      createdAt: datum(x.createdAt),
      reviewAngefordertAm: datumOder(x.reviewAngefordertAm),
      reviewAm: datumOder(x.reviewAm),
      freigabeAngefordertAm: datumOder(x.freigabeAngefordertAm),
      freigegebenAm: datumOder(x.freigegebenAm),
      snapshot: (x.snapshot as Snapshot | null) ?? null,
    })),
    freigaben: v.freigaben.map(({ codeStatus, zustellung: _zustellung, ...f }) => ({
      ...f,
      angefordertAm: datum(f.angefordertAm),
      codeAblauf: datumOder(f.codeAblauf),
      erledigtAm: datumOder(f.erledigtAm),
      hatCode: codeStatus === 'AKTIV' || codeStatus === 'ABGELAUFEN',
    })),
    zurueckweisungen: v.zurueckweisungen.map((z) => ({ ...z, at: datum(z.at) })),
    bausteine: (v.bausteine as BausteinSatz | null) ?? null,
  };
}

/** Versionen, Freigaben und lebende Bausteine zum Stichtag; null ohne Zugriff. */
export async function ladeBeschreibungsDaten(
  mandantId: string,
  standIso: string,
): Promise<BeschreibungsDaten | null> {
  const z = zustaendigkeit(mandantId);
  const v = await liesImDienst(mandantId, (ctx) =>
    ladeBeschreibung(ctx, {
      mandantId,
      stand: standIso,
      ...(z.berufstraegerId ? { berufstraegerId: z.berufstraegerId } : {}),
      ...(z.bearbeitungId ? { bearbeitungId: z.bearbeitungId } : {}),
    }),
  );
  return v && abbilden(v);
}

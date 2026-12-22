import 'server-only';
import type { Geschaeftsprofil } from '@tcms/domain';
import { isoDatum } from '@tcms/domain';
import { ladeProfil, type ProfilVorschlag } from '@tcms/service';
import type { TcmsKontext } from './kontext';
import { datum, datumOder, liesImDienst } from './lesezugriff';

// =============================================================================
// Profil-Tab: Profilstände und Risikoentscheidungen aus @tcms/service (Bereich
// risiken-kontrollen), im Dienstkontext der angemeldeten Person und zum
// Stichtag des Kontexts; hier nur in die Anzeigeform der Demo (Date)
// übertragen.
// =============================================================================

export interface ProfilStandView {
  id: string;
  antworten: Geschaeftsprofil;
  gueltigAb: Date;
  gueltigBis: Date | null;
  erstelltVon: string | null;
  createdAt: Date;
}

export interface RisikoEntscheidungView {
  id: string;
  code: string;
  kern: boolean;
  entscheidung: 'VORGESCHLAGEN' | 'UEBERNOMMEN' | 'ABGELEHNT';
  vorschlagsgrund: string | null;
  ablehnungsgrund: string | null;
  inaktivAb: Date | null;
  neuBewerten: boolean;
  createdAt: Date;
}

/**
 * Profilstände (aufsteigend), Vorschläge des gültigen Stands und
 * Risikoentscheidungen des Programms zum Stichtag.
 */
export async function ladeProfilDaten(ctx: TcmsKontext): Promise<{
  staende: ProfilStandView[];
  vorschlaege: ProfilVorschlag[];
  risiken: RisikoEntscheidungView[];
}> {
  const mandantId = ctx.mandant.id;
  const p = await liesImDienst(mandantId, (c) =>
    ladeProfil(c, { mandantId, stand: isoDatum(ctx.stand) }),
  );
  if (!p) return { staende: [], vorschlaege: [], risiken: [] };
  return {
    staende: p.staende.map((s) => ({
      id: s.id,
      antworten: s.antworten,
      gueltigAb: datum(s.gueltigAb),
      gueltigBis: datumOder(s.gueltigBis),
      erstelltVon: s.erstelltVon,
      createdAt: datum(s.createdAt),
    })),
    vorschlaege: p.vorschlaege,
    risiken: p.risiken.map((r) => ({
      ...r,
      inaktivAb: datumOder(r.inaktivAb),
      createdAt: datum(r.createdAt),
    })),
  };
}

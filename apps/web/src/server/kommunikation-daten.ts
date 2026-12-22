import 'server-only';
import { ladeFreigabenHistorie } from '@tcms/service';
import { datum, datumOder, liesImDienst } from './lesezugriff';

// =============================================================================
// S13 Kommunikation: Freigaben und Kenntnisnahmen des Programms zum Stichtag
// über den Service-Lader `ladeFreigabenHistorie` (Status zum Stichtag: eine
// später erledigte Anforderung gilt am Stichtag als offen).
// =============================================================================

export interface FreigabeZeile {
  id: string;
  art: 'ZIELE' | 'BESCHREIBUNG' | 'RISIKOAKZEPTANZ' | 'AUFKLAERUNG' | 'KENNTNISNAHME';
  titel: string;
  empfaengerId: string;
  angefordertVon: string;
  angefordertAm: Date;
  status: 'OFFEN' | 'FREIGEGEBEN' | 'ABGELEHNT';
  erledigtAm: Date | null;
  anmerkung: string | null;
  codeAblauf: Date | null;
}

export async function ladeFreigaben(mandantId: string, standIso: string): Promise<FreigabeZeile[]> {
  const h = await liesImDienst(mandantId, (ctx) =>
    ladeFreigabenHistorie(ctx, { mandantId, stand: standIso }),
  );
  return (h?.freigaben ?? []).map((f) => ({
    ...f,
    angefordertAm: datum(f.angefordertAm),
    erledigtAm: datumOder(f.erledigtAm),
    codeAblauf: f.codeStatus === 'AKTIV' ? datumOder(f.codeAblauf) : null,
  }));
}

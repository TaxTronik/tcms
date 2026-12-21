// =============================================================================
// Rückrechnung zum Stichtag für Risiken (kern/rueckrechnung.ts lädt die
// Audit-Einträge): Die Risikozeile trägt nur die heutige Freigabe, jede
// Neubewertung, Einreichung, Freigabe und Zurückweisung überschreibt sie. Das
// Audit dieser Schritte nennt den vollständigen Stand davor (`freigabeVorher`).
// =============================================================================

import type { FruehererEintrag, SpaeterEintrag } from './rueckrechnung';

const FREIGABE_STATUS = ['IDENTIFIZIERT', 'BEWERTET', 'ZUR_FREIGABE', 'FREIGEGEBEN'] as const;
type FreigabeStatus = (typeof FREIGABE_STATUS)[number];

/** Freigabe eines Risikos (Vier-Augen): Status, einreichende und freigebende Person. */
export interface RisikoFreigabe {
  freigabe: FreigabeStatus;
  freigabeEingereichtVon: string | null;
  freigegebenVon: string | null;
  freigegebenAm: Date | null;
}

/** Freigabestand vor einem Schritt für dessen Audit-Detail (nur IDs, Status, Zeitpunkt). */
export function freigabeVorher(r: RisikoFreigabe) {
  return {
    status: r.freigabe,
    eingereichtVon: r.freigabeEingereichtVon,
    freigegebenVon: r.freigegebenVon,
    freigegebenAm: r.freigegebenAm?.toISOString() ?? null,
  };
}

const alsStatus = (x: unknown): FreigabeStatus | null =>
  FREIGABE_STATUS.find((s) => s === x) ?? null;
const alsId = (x: unknown): string | null => (typeof x === 'string' ? x : null);

/** Gegenstück zu `freigabeVorher`; `null` bei Einträgen ohne diese Angabe (Altbestand). */
function leseFreigabeVorher(e: SpaeterEintrag): RisikoFreigabe | null {
  const v = e.detail['freigabeVorher'];
  if (!v || typeof v !== 'object') return null;
  const { status, eingereichtVon, freigegebenVon, freigegebenAm } = v as Record<string, unknown>;
  const freigabe = alsStatus(status);
  if (!freigabe) return null;
  return {
    freigabe,
    freigabeEingereichtVon: alsId(eingereichtVon),
    freigegebenVon: alsId(freigegebenVon),
    freigegebenAm: typeof freigegebenAm === 'string' ? new Date(freigegebenAm) : null,
  };
}

/** Status vor einem Schritt; `null`: der Eintrag ändert die Freigabe nicht. */
function statusVor(e: SpaeterEintrag): FreigabeStatus | null {
  const genannt = leseFreigabeVorher(e);
  if (genannt) return genannt.freigabe;
  switch (e.aktion) {
    case 'tcms.risiko.neu_bewertet':
      return alsStatus((e.detail['freigabe'] as Record<string, unknown> | undefined)?.['vorher']);
    case 'tcms.risiko.zur_freigabe':
      return 'BEWERTET';
    case 'tcms.risiko.freigegeben':
    case 'tcms.risiko.zurueckgewiesen':
      return 'ZUR_FREIGABE';
    default:
      return null;
  }
}

/**
 * Freigabe eines Risikos zum Stichtag: der Stand vor dem ersten späteren Schritt. Altbestand
 * ohne `freigabeVorher`: Status aus der Art des Schritts; Personen und Zeitpunkt aus den
 * Einträgen bis zum Stichtag (`frueher`), sonst unbekannt (`null`) – nie die späteren.
 */
export function risikoFreigabeZumStand(
  r: RisikoFreigabe,
  spaeter: readonly SpaeterEintrag[],
  frueher: readonly FruehererEintrag[],
): RisikoFreigabe {
  const schritte = spaeter.filter((e) => statusVor(e) !== null);
  const erster = schritte[0];
  if (!erster) {
    const { freigabe, freigabeEingereichtVon, freigegebenVon, freigegebenAm } = r;
    return { freigabe, freigabeEingereichtVon, freigegebenVon, freigegebenAm };
  }
  const genannt = leseFreigabeVorher(erster);
  if (genannt) return genannt;

  const freigabe = statusVor(erster)!;
  const eingereicht = frueher.at(-1);
  const freigabeEingereichtVon =
    freigabe !== 'ZUR_FREIGABE' && freigabe !== 'FREIGEGEBEN'
      ? null
      : (alsId(erster.detail['eingereichtVon']) ??
        (eingereicht?.aktion === 'tcms.risiko.zur_freigabe'
          ? eingereicht.actorId
          : alsId(eingereicht?.detail['eingereichtVon'])));
  // Die letzte Freigabe überschreibt nur eine erneute Freigabe; davor nennt sie der nächste
  // Schritt mit `freigabeVorher` oder die Zeile.
  const massgeblich = schritte.find(
    (e) => e.aktion === 'tcms.risiko.freigegeben' || leseFreigabeVorher(e),
  );
  const freigabeDavor = frueher.filter((e) => e.aktion === 'tcms.risiko.freigegeben').at(-1);
  const letzte = !massgeblich
    ? r
    : (leseFreigabeVorher(massgeblich) ?? {
        freigegebenVon: freigabeDavor?.actorId ?? null,
        freigegebenAm: freigabeDavor?.at ?? null,
      });
  return {
    freigabe,
    freigabeEingereichtVon,
    freigegebenVon: letzte.freigegebenVon,
    freigegebenAm: letzte.freigegebenAm,
  };
}

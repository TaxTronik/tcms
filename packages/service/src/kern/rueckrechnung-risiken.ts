// =============================================================================
// Rückrechnung zum Stichtag für Risiken (kern/rueckrechnung.ts lädt die
// Audit-Einträge): Die Risikozeile trägt nur die heutige Freigabe, jede
// Neubewertung, Einreichung, Freigabe und Zurückweisung überschreibt sie. Das
// Audit dieser Schritte nennt den vollständigen Stand davor (`freigabeVorher`).
// Übersteuerungen tragen Zeitpunkte, Vorschläge die Entscheidung vor der Aufnahme.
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
const alsText = (x: unknown): string | null => (typeof x === 'string' ? x : null);

/** Gegenstück zu `freigabeVorher`; `null` bei Einträgen ohne diese Angabe (Altbestand). */
function leseFreigabeVorher(e: SpaeterEintrag): RisikoFreigabe | null {
  const v = e.detail['freigabeVorher'];
  if (!v || typeof v !== 'object') return null;
  const { status, eingereichtVon, freigegebenVon, freigegebenAm } = v as Record<string, unknown>;
  const freigabe = alsStatus(status);
  if (!freigabe) return null;
  return {
    freigabe,
    freigabeEingereichtVon: alsText(eingereichtVon),
    freigegebenVon: alsText(freigegebenVon),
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

const FREIGABE_BELEGE: ReadonlySet<string> = new Set([
  'tcms.risiko.zur_freigabe',
  'tcms.risiko.freigegeben',
]);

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
  const schritteDavor = frueher.filter((e) => FREIGABE_BELEGE.has(e.aktion));
  const eingereicht = schritteDavor.at(-1);
  const freigabeEingereichtVon =
    freigabe !== 'ZUR_FREIGABE' && freigabe !== 'FREIGEGEBEN'
      ? null
      : (alsText(erster.detail['eingereichtVon']) ??
        (eingereicht?.aktion === 'tcms.risiko.zur_freigabe'
          ? eingereicht.actorId
          : alsText(eingereicht?.detail['eingereichtVon'])));
  // Die letzte Freigabe überschreibt nur eine erneute Freigabe; davor nennt sie der nächste
  // Schritt mit `freigabeVorher` oder die Zeile.
  const massgeblich = schritte.find(
    (e) => e.aktion === 'tcms.risiko.freigegeben' || leseFreigabeVorher(e),
  );
  const freigabeDavor = schritteDavor.filter((e) => e.aktion === 'tcms.risiko.freigegeben').at(-1);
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

/** Entscheidung über eine Übersteuerung und deren Aufhebung. */
export interface UebersteuerungEntscheidung {
  status: 'BEANTRAGT' | 'FREIGEGEBEN' | 'ABGELEHNT' | 'AUFGEHOBEN';
  entschiedenVon: string | null;
  entschiedenAm: Date | null;
  aufgehobenVon: string | null;
  aufgehobenAm: Date | null;
}

/** Übersteuerung zum Stichtag: Spätere Entscheidung und Aufhebung sind noch nicht geschehen. */
export function uebersteuerungZumStand(
  u: UebersteuerungEntscheidung,
  ende: Date,
): UebersteuerungEntscheidung {
  const { status, entschiedenVon, entschiedenAm, aufgehobenVon, aufgehobenAm } = u;
  const aufhebungOffen = { aufgehobenVon: null, aufgehobenAm: null };
  if (entschiedenAm && entschiedenAm > ende)
    return { status: 'BEANTRAGT', entschiedenVon: null, entschiedenAm: null, ...aufhebungOffen };
  if (aufgehobenAm && aufgehobenAm > ende)
    return { status: 'FREIGEGEBEN', entschiedenVon, entschiedenAm, ...aufhebungOffen };
  return { status, entschiedenVon, entschiedenAm, aufgehobenVon, aufgehobenAm };
}

type Aufnahme = 'VORGESCHLAGEN' | 'UEBERNOMMEN' | 'ABGELEHNT';

/**
 * Entscheidung über einen Vorschlag zum Stichtag: vor einer späteren Aufnahme die dort
 * genannte (`vorher`). Ihren Grund hat die Aufnahme überschrieben; er steht im Audit der
 * Ablehnung (`frueher`), sonst unbekannt (`null`).
 */
export function vorschlagZumStand(
  r: { entscheidung: Aufnahme; vorschlagsgrund: string | null },
  spaeter: readonly SpaeterEintrag[],
  frueher: readonly FruehererEintrag[],
): { entscheidung: Aufnahme; vorschlagsgrund: string | null } {
  const vorher = spaeter.find((e) => e.aktion === 'tcms.risiko.aufgenommen')?.detail['vorher'];
  if (vorher !== 'VORGESCHLAGEN' && vorher !== 'ABGELEHNT')
    return { entscheidung: r.entscheidung, vorschlagsgrund: r.vorschlagsgrund };
  const abgelehnt = frueher.filter((e) => e.aktion === 'tcms.risiko.abgelehnt').at(-1);
  return { entscheidung: vorher, vorschlagsgrund: alsText(abgelehnt?.detail['vorschlagsgrund']) };
}

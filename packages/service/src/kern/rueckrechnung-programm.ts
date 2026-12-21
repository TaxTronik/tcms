// =============================================================================
// Rückrechnung zum Stichtag für Compliance-Ziele und Versionen der
// CMS-Beschreibung. Ziele: Die Freigabe trägt einen Zeitpunkt, die Anforderung
// davor steht nur im Audit des Teilbereichs. Beschreibung: Zurückweisung und
// erneute Einreichung überschreiben Personen und Zeitpunkte der Kanzlei-Review.
// =============================================================================

import type { FruehererEintrag, SpaeterEintrag } from './rueckrechnung';

/** Freigabe eines Compliance-Ziels durch die gesetzliche Vertretung. */
export interface ZielFreigabe {
  freigabe: 'ENTWURF' | 'AUSSTEHEND' | 'FREIGEGEBEN';
  freigegebenAm: Date | null;
  freigegebenVon: string | null;
}

/**
 * Freigabe eines Ziels zum Stichtag. `spaeter`: spätere Einträge seines Teilbereichs. Eine
 * spätere Anforderung nennt die betroffenen Ziele (`ziele`); ohne diese Angabe gilt sie für
 * alle nicht freigegebenen Ziele des Teilbereichs.
 */
export function zielFreigabeZumStand(
  z: ZielFreigabe & { id: string },
  spaeter: readonly SpaeterEintrag[],
  ende: Date,
): ZielFreigabe {
  const { freigabe, freigegebenAm, freigegebenVon } = z;
  if (freigabe === 'FREIGEGEBEN' && freigegebenAm && freigegebenAm <= ende)
    return { freigabe, freigegebenAm, freigegebenVon };
  const angefordert = spaeter.some((e) => {
    const ziele = e.detail['ziele'];
    return (
      e.aktion === 'tcms.ziele.freigabe_angefordert' &&
      (!Array.isArray(ziele) || ziele.includes(z.id))
    );
  });
  return {
    freigabe: angefordert || freigabe === 'ENTWURF' ? 'ENTWURF' : 'AUSSTEHEND',
    freigegebenAm: null,
    freigegebenVon: null,
  };
}

interface Review {
  reviewAngefordertVon: string | null;
  reviewAngefordertAm: Date | null;
  reviewVon: string | null;
  reviewAm: Date | null;
}
const KEINE_REVIEW: Review = {
  reviewAngefordertVon: null,
  reviewAngefordertAm: null,
  reviewVon: null,
  reviewAm: null,
};

/** Review-Angaben, die eine Zurückweisung löscht, für deren Audit-Detail (IDs, Zeitpunkte). */
export function reviewVorher(v: Review) {
  return {
    angefordertVon: v.reviewAngefordertVon,
    angefordertAm: v.reviewAngefordertAm?.toISOString() ?? null,
    abgeschlossenVon: v.reviewVon,
    abgeschlossenAm: v.reviewAm?.toISOString() ?? null,
  };
}

const REVIEW_ANGEFORDERT = 'tcms.beschreibung.review_angefordert';
const REVIEW_ABGESCHLOSSEN = 'tcms.beschreibung.review_abgeschlossen';
const REVIEW_ZURUECKGEWIESEN = 'tcms.beschreibung.review_zurueckgewiesen';
const ABLOESUNG: ReadonlySet<string> = new Set([
  'tcms.beschreibung.abgeloest',
  'tcms.beschreibung.freigabe_zurueckgezogen',
]);

/** Review vor einer späteren Zurückweisung: aus deren Detail, im Altbestand aus `frueher`. */
function zurueckgewieseneReview(
  zurueckweisung: SpaeterEintrag,
  frueher: readonly FruehererEintrag[],
): Review {
  const r = zurueckweisung.detail['review'];
  if (r && typeof r === 'object') {
    const { angefordertVon, angefordertAm, abgeschlossenVon, abgeschlossenAm } = r as Record<
      string,
      unknown
    >;
    const person = (x: unknown) => (typeof x === 'string' ? x : null);
    const zeit = (x: unknown) => (typeof x === 'string' ? new Date(x) : null);
    return {
      reviewAngefordertVon: person(angefordertVon),
      reviewAngefordertAm: zeit(angefordertAm),
      reviewVon: person(abgeschlossenVon),
      reviewAm: zeit(abgeschlossenAm),
    };
  }
  const letzter = (aktion: string) => frueher.filter((e) => e.aktion === aktion).at(-1);
  const angefordert = letzter(REVIEW_ANGEFORDERT);
  const abschluss = letzter(REVIEW_ABGESCHLOSSEN);
  const gilt = abschluss && angefordert && abschluss.at >= angefordert.at ? abschluss : undefined;
  return {
    reviewAngefordertVon: angefordert?.actorId ?? null,
    reviewAngefordertAm: angefordert?.at ?? null,
    reviewVon: gilt?.actorId ?? null,
    reviewAm: gilt?.at ?? null,
  };
}

/** Status und Schritte einer Beschreibungsversion. */
export interface VersionSchritte extends Review {
  status: 'ENTWURF' | 'KANZLEI_REVIEW' | 'BEIM_MANDANTEN' | 'FREIGEGEBEN' | 'ABGELOEST';
  freigabeAngefordertAm: Date | null;
  freigegebenVon: string | null;
  freigegebenAm: Date | null;
}
type VersionZeile = VersionSchritte & { id: string; createdAt: Date };

/**
 * Beschreibungsversion zum Stichtag. Freigabe, Anforderung und Review-Abschluss tragen
 * Zeitpunkte; eine Review, die später zurückgewiesen oder erneut eingereicht wurde, folgt
 * aus dem ersten späteren Eintrag dazu. Altbestand ohne `review` im Detail der
 * Zurückweisung: Personen und Zeitpunkte aus den Einträgen bis zum Stichtag, sonst
 * unbekannt (`null`) – die Version bleibt in der Review. `alle`: Versionen des Programms.
 */
export function beschreibungZumStand(
  v: VersionZeile,
  alle: readonly VersionZeile[],
  spaeter: readonly SpaeterEintrag[],
  frueher: readonly FruehererEintrag[],
  ende: Date,
): VersionSchritte {
  const bis = (d: Date | null) => (d && d <= ende ? d : null);
  // Eine Einreichung bis zum Stichtag, die noch in der Zeile steht, wurde nicht überschrieben.
  const ueberschrieben = bis(v.reviewAngefordertAm)
    ? undefined
    : spaeter.find((e) => e.aktion === REVIEW_ANGEFORDERT || e.aktion === REVIEW_ZURUECKGEWIESEN);
  const zurueckgewiesen = ueberschrieben?.aktion === REVIEW_ZURUECKGEWIESEN;
  const roh = !ueberschrieben
    ? v
    : zurueckgewiesen
      ? zurueckgewieseneReview(ueberschrieben, frueher)
      : KEINE_REVIEW;
  const review: Review = {
    reviewAngefordertVon: bis(roh.reviewAngefordertAm) ? roh.reviewAngefordertVon : null,
    reviewAngefordertAm: bis(roh.reviewAngefordertAm),
    reviewVon: bis(roh.reviewAm) ? roh.reviewVon : null,
    reviewAm: bis(roh.reviewAm),
  };
  const freigegebenAm = bis(v.freigegebenAm);
  const freigabeAngefordertAm = bis(v.freigabeAngefordertAm);
  const abgeloest = freigegebenAm
    ? alle.some((x) => x.createdAt > v.createdAt && bis(x.freigegebenAm))
    : // Nie freigegeben: beim Mandanten durch eine neuere Version ersetzt.
      v.status === 'ABGELOEST' &&
      !v.freigegebenAm &&
      freigabeAngefordertAm != null &&
      !spaeter.some((e) => ABLOESUNG.has(e.aktion));
  return {
    ...review,
    freigabeAngefordertAm,
    freigegebenVon: freigegebenAm ? v.freigegebenVon : null,
    freigegebenAm,
    status: abgeloest
      ? 'ABGELOEST'
      : freigegebenAm
        ? 'FREIGEGEBEN'
        : freigabeAngefordertAm
          ? 'BEIM_MANDANTEN'
          : zurueckgewiesen || review.reviewAngefordertAm
            ? 'KANZLEI_REVIEW'
            : 'ENTWURF',
  };
}

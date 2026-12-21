// =============================================================================
// Rückrechnung zum Stichtag für Compliance-Ziele: Die Freigabe trägt einen
// Zeitpunkt, die Anforderung davor steht nur im Audit des Teilbereichs.
// =============================================================================

import type { SpaeterEintrag } from './rueckrechnung';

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

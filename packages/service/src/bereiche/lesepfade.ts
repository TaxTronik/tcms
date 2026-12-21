// =============================================================================
// Fachoperationen und Lader des Bereichs „lesepfade" (Welle 2) sowie der
// gemeinsame Kern aller Bereiche (`../kern`): Tax-CMS-Kontext, Nummernkreise,
// Stichtag-Helfer. Export über diese Datei, weil `src/index.ts` nur die
// Bereichsdateien re-exportiert.
// =============================================================================

export {
  jeAktuellerKontext,
  KONTEXT_BLOCK,
  ladeKontext,
  maskiereFeststellung,
  type BeschreibungView,
  type DurchfuehrungView,
  type EreignisView,
  type FeststellungMaskiert,
  type FeststellungSicht,
  type FeststellungView,
  type KennzahlDef,
  type KontaktRolleView,
  type KontextZugang,
  type KontrolleView,
  type LandView,
  type RisikoView,
  type Schritt,
  type TcmsKontext,
} from '../kern/tcms-kontext';
export {
  naechsteEreignisnummer,
  naechsteEreignisnummern,
  naechsteFeststellungsnummer,
  naechsteWiedervorlageNr,
} from '../kern/nummern';
export type { ProfilVorschlag } from '../kern/vorschlaege';
export { auditGrenze, heuteDatum, leseStand, tagAlsDatum, tagesende } from '../kern/zeit';
export { kontextAlsAntwort, kontextRechte, leseKontext } from './lesepfade/kontext';
export { ladePortfolio, portfolioZeile } from './lesepfade/portfolio';
export { ladeArbeitskorb } from './lesepfade/arbeitskorb';
export { ladePortalUebersicht } from './lesepfade/portal';
export { brauchtBearbeitung, setzeMandantAnker } from './lesepfade/mandant';
export { ladeKontakte, setzeKontaktRollen } from './lesepfade/kontakte';
export { ladeAudit, pruefeAudit, PRUEF_SEITE, PRUEF_ZEITBUDGET_MS } from './lesepfade/audit';

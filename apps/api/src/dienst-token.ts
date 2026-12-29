// =============================================================================
// Dienst-Token (ADR 0001, Abschnitte 3.1 und 3.5).
//
// `Authorization: Bearer <token>`, genau ein Leerzeichen, Schema-Schreibweise
// genau `Bearer` (strenger als RFC 9110, die kanzleikonsole ist der einzige
// Aufrufer). Vergleich in konstanter Zeit gegen jeden Listeneintrag:
// SHA-256 beider Seiten, dann `timingSafeEqual`, ohne vorzeitigen Abbruch.
//
// Jedes Token gehört einem benannten Aufrufer (Prozess der kanzleikonsole).
// Eintrag der Konfiguration: `<aufrufer>:<token>`; auf der Leitung steht nur
// das Token. Der Dienst nimmt es nur zusammen mit einem Akteurschlüssel
// desselben Aufrufers an, deshalb braucht jeder Aufrufer beides
// (`pruefeAufrufer`).
// =============================================================================

import { createHash, timingSafeEqual } from 'node:crypto';

/** b64token nach RFC 6750; zugleich die erlaubte Zeichenmenge der Konfiguration. */
export const B64TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;
const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
/** Dieselbe Form wie `AufruferSchema` des Vertrags (Schlüsselliste); ein Test vergleicht beide. */
export const AUFRUFER = /^[a-z][a-z0-9-]{0,31}$/;

/** Dienst-Token eines Aufrufers. */
export interface DienstToken {
  readonly aufrufer: string;
  readonly token: string;
}

const sha256 = (wert: string) => createHash('sha256').update(wert, 'utf8').digest();

/**
 * Teilt `<aufrufer>:<token>`; `null` ohne gültigen Aufrufer. Das Token prüft die
 * Konfiguration.
 */
export function teileTokenEintrag(eintrag: string): DienstToken | null {
  const trenner = eintrag.indexOf(':');
  const aufrufer = eintrag.slice(0, Math.max(trenner, 0));
  return AUFRUFER.test(aufrufer) ? { aufrufer, token: eintrag.slice(trenner + 1) } : null;
}

/**
 * Jeder Aufrufer braucht Token und Akteurschlüssel: Einer ohne Schlüssel hätte
 * keine festgelegten Akteursarten, einer ohne Token wäre ein Tippfehler im
 * Namen. Liefert die Meldung oder `null`; sie nennt nur Positionen.
 */
export function pruefeAufrufer(
  tokens: readonly DienstToken[],
  schluessel: Iterable<{ readonly aufrufer: string }>,
): string | null {
  const jeSchluessel = [...schluessel].map((s) => s.aufrufer);
  const ohneSchluessel = tokens.findIndex((t) => !jeSchluessel.includes(t.aufrufer));
  if (ohneSchluessel >= 0) {
    return `Dienst-Token ${ohneSchluessel + 1}: Aufrufer ohne Akteurschlüssel`;
  }
  const ohneToken = jeSchluessel.findIndex((a) => !tokens.some((t) => t.aufrufer === a));
  return ohneToken < 0 ? null : `Akteurschlüssel ${ohneToken + 1}: Aufrufer ohne Dienst-Token`;
}

type SchluesselAngabe = { readonly aufrufer: string; readonly arten: readonly string[] };

/** Aufrufer, deren Schlüssel mindestens eine der Akteursarten bestätigen darf. */
export function aufruferMitArt(
  schluessel: Iterable<SchluesselAngabe>,
  arten: readonly string[],
): Set<string> {
  return new Set(
    [...schluessel].filter((s) => s.arten.some((a) => arten.includes(a))).map((s) => s.aufrufer),
  );
}

/** Aufrufer und Akteursarten fürs Startprotokoll: `kanzlei:KANZLEI+SYSTEM portal:MANDANT`. */
export function beschreibeAufrufer(schluessel: Iterable<SchluesselAngabe>): string {
  const eintraege = [...schluessel].map((s) => `${s.aufrufer}:${[...s.arten].sort().join('+')}`);
  return [...new Set(eintraege)].sort().join(' ');
}

/**
 * Liefert eine Prüffunktion für den `Authorization`-Header: der Aufrufer, dem
 * das Token gehört, oder `null`.
 */
export function erzeugeTokenPruefung(
  tokens: readonly DienstToken[],
): (authorization: string | null) => string | null {
  if (tokens.length === 0) throw new Error('Dienst-Token: Liste ist leer');
  const eintraege = tokens.map((t) => ({ aufrufer: t.aufrufer, hash: sha256(t.token) }));
  return (authorization) => {
    if (typeof authorization !== 'string') return null;
    const treffer = BEARER.exec(authorization);
    if (!treffer) return null;
    const kandidat = sha256(treffer[1]!);
    let aufrufer: string | null = null;
    for (const e of eintraege) aufrufer = timingSafeEqual(kandidat, e.hash) ? e.aufrufer : aufrufer;
    return aufrufer;
  };
}

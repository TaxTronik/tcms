// =============================================================================
// Risikovorschläge aus dem Geschäftsprofil gegen das Inventar (Befund 21): eine
// Ableitung für Kontext, Phase 2, Risikoliste, Profil und Profiländerung. Ein
// Vorschlag ohne Risikozeile ist offen; Zeilen entstehen erst mit der
// Entscheidung (Version 1, Aufnahme oder Ablehnung).
// =============================================================================

import { schlageRisikenVor } from '@tcms/domain';
import { leseProfil } from './profil';

/** Risikozeile, soweit die Entscheidung davon abhängt. */
export interface EntscheidungsZeile {
  id: string;
  code: string;
  entscheidung: 'VORGESCHLAGEN' | 'UEBERNOMMEN' | 'ABGELEHNT';
  vorschlagsgrund: string | null;
  ablehnungsgrund: string | null;
  /** Zeitpunkt der letzten Entscheidung (Aufnahme oder Ablehnung). */
  aktivAb: Date;
  inaktivAb: Date | null;
  createdAt: Date;
}

export interface ProfilVorschlag {
  code: string;
  kern: boolean;
  grund: string;
  frage: string;
  entscheidung: 'OFFEN' | 'UEBERNOMMEN' | 'ABGELEHNT' | 'DEAKTIVIERT';
  risikoId: string | null;
}

export interface KontextVorschlag {
  /** Risikozeile; `null`, solange über den Vorschlag nicht entschieden ist. */
  id: string | null;
  code: string;
  grund: string | null;
  entscheidung: 'VORGESCHLAGEN' | 'ABGELEHNT';
  ablehnungsgrund: string | null;
}

/**
 * Entscheidung einer Zeile zum Stichtag. Übernommen wird höchstens einmal,
 * abgelehnt nur davor: Lag die letzte Entscheidung später, galt bei einer
 * Aufnahme mit Ablehnungsgrund noch die Ablehnung, sonst keine.
 */
export function entscheidungZumStand(
  r: Pick<EntscheidungsZeile, 'entscheidung' | 'ablehnungsgrund' | 'aktivAb'>,
  ende: Date,
): EntscheidungsZeile['entscheidung'] {
  if (r.aktivAb.getTime() <= ende.getTime()) return r.entscheidung;
  return r.entscheidung === 'UEBERNOMMEN' && r.ablehnungsgrund ? 'ABGELEHNT' : 'VORGESCHLAGEN';
}

/** Katalogvorschläge des Profils mit der Entscheidung zum Stichtag (Tagesende `ende`). */
export function profilVorschlaege(
  antworten: unknown,
  risiken: readonly EntscheidungsZeile[],
  ende: Date,
): ProfilVorschlag[] {
  const { profil } = leseProfil(antworten);
  if (!profil) return [];
  const zeileJe = new Map(
    risiken.filter((r) => r.createdAt.getTime() <= ende.getTime()).map((r) => [r.code, r]),
  );
  return schlageRisikenVor(profil).map((v) => {
    const r = zeileJe.get(v.code);
    const e = r ? entscheidungZumStand(r, ende) : 'VORGESCHLAGEN';
    const deaktiviert = r?.inaktivAb != null && r.inaktivAb.getTime() <= ende.getTime();
    return {
      code: v.code,
      kern: v.kern,
      grund: v.grund,
      frage: v.frage,
      entscheidung:
        e === 'VORGESCHLAGEN' ? 'OFFEN' : e === 'UEBERNOMMEN' && deaktiviert ? 'DEAKTIVIERT' : e,
      risikoId: r?.id ?? null,
    };
  });
}

/** Offene Vorschläge des Profils und alle Ablehnungen des Inventars zum Stichtag, nach Code. */
export function offeneUndAbgelehnte(
  antworten: unknown,
  risiken: readonly EntscheidungsZeile[],
  ende: Date,
): KontextVorschlag[] {
  const offen = profilVorschlaege(antworten, risiken, ende)
    .filter((v) => v.entscheidung === 'OFFEN')
    .map((v) => ({
      id: v.risikoId,
      code: v.code,
      grund: v.grund,
      entscheidung: 'VORGESCHLAGEN' as const,
      ablehnungsgrund: null,
    }));
  const abgelehnt = risiken
    .filter(
      (r) =>
        r.createdAt.getTime() <= ende.getTime() && entscheidungZumStand(r, ende) === 'ABGELEHNT',
    )
    .map((r) => ({
      id: r.id,
      code: r.code,
      grund: r.vorschlagsgrund,
      entscheidung: 'ABGELEHNT' as const,
      ablehnungsgrund: r.ablehnungsgrund,
    }));
  return [...offen, ...abgelehnt].sort((a, b) => a.code.localeCompare(b.code));
}

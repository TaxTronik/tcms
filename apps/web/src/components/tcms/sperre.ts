import { KEIN_RECHT } from '@/server/aktion';
import { NUR_AKTUELL, type StaffSeite } from '@/server/seite';

/** Grund, warum die Seite keine Änderung zulässt; `null`, wenn die Person bearbeiten darf. */
export function schreibSperre(seite: Pick<StaffSeite, 'ctx' | 'darfBearbeiten'>): string | null {
  if (seite.ctx.historisch) return NUR_AKTUELL;
  return seite.darfBearbeiten ? null : KEIN_RECHT;
}

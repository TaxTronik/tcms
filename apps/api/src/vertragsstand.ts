// =============================================================================
// Vertragsstand: eine Zahl für „welcher Vertrag“, aus dem Inhalt bestimmt statt
// von Hand gepflegt. Der Dienst nennt ihn in `/v1/health`; die kanzleikonsole
// rechnet ihn beim Übernehmen über ihre Kopie des Vertrags und vergleicht.
//
// SHA-256 über die Zeilen `<sha256>  <pfad>\n` der TypeScript-Quellen unter
// `packages/contract/src` ohne Tests, nach Pfad sortiert (Form von `sha256sum`).
// Ohne Tests, weil sie weder im Build-Kontext noch in der Kopie liegen.
//
// Der Build des Images setzt den Wert ins Bundle; nur in der Entwicklung
// rechnet ihn der Start aus den Quellen.
// =============================================================================

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const sha256 = (inhalt: string | Buffer) => createHash('sha256').update(inhalt).digest('hex');

export function vertragsstand(quellen: string): string {
  const pfade = readdirSync(quellen, { recursive: true, encoding: 'utf8' })
    .map((pfad) => pfad.replaceAll('\\', '/'))
    .filter((pfad) => pfad.endsWith('.ts') && !/(^|\/)__tests__\/|\.(test|spec)\.ts$/.test(pfad))
    .sort();
  if (pfade.length === 0) throw new Error('Vertragsstand: keine Quellen des Vertrags gefunden');
  return sha256(pfade.map((p) => `${sha256(readFileSync(join(quellen, p)))}  ${p}\n`).join(''));
}

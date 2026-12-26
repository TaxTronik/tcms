import Link from 'next/link';
import { Leerzustand } from './leer';

/**
 * Detailansicht eines Objekts, das es zum gewählten Stichtag noch nicht gab. Nur
 * verwenden, wenn die Person das Objekt heute lesen darf: Fremde, unbekannte und
 * maskierte Objekte bleiben ohne Hinweis „nicht gefunden".
 */
export function NichtImStand({ text, href }: { text: string; href: string }) {
  return (
    <div className="card">
      <Leerzustand icon="History" text={text}>
        <Link href={href} className="btn-secondary">
          Zum aktuellen Stand
        </Link>
      </Leerzustand>
    </div>
  );
}

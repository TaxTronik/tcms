'use client';

import { useLayoutEffect } from 'react';
import { stelleDarstellungHer } from './darstellung';

/**
 * Beim direkten Aufruf einer Seite mit 404 baut React das Dokument im Browser
 * neu auf: Das Skript im Kopf läuft dann nicht, und die Klasse `dark` fehlte
 * auch auf allen folgenden Seiten bis zum nächsten vollständigen Laden.
 */
export function DarstellungNachziehen() {
  useLayoutEffect(() => stelleDarstellungHer(document), []);
  return null;
}

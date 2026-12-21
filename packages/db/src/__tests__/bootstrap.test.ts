// Rollen-Bootstrap: eine Quelle für Entwicklung (prisma/init/01_bootstrap.sql)
// und Betrieb (betrieb/bootstrap.sql, Image tcms-migrate). Die Prüfung steht in
// `src/testing/bootstrap-pruefung.ts` (gemeinsam mit fibu, das sie als vendorte
// Kopie übernimmt) und liest die Werte des Dienstes aus `dienst.conf`.

import { fileURLToPath } from 'node:url';
import { pruefeBootstrap } from '../testing/bootstrap-pruefung';

pruefeBootstrap({ paket: fileURLToPath(new URL('../..', import.meta.url)) });

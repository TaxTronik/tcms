// =============================================================================
// tcms-migrate (packages/db/betrieb/migrate.sh) gegen frische Datenbanken. Die
// Suite steht in `src/testing/laeufer-pruefung.ts` (gemeinsam mit fibu, das sie
// als vendorte Kopie übernimmt); die Werte des Dienstes liest sie aus
// `dienst.conf`. Nur mit TCMS_MIGRATE_TESTS=1 und
// TCMS_MIGRATE_TEST_SUPERUSER_URL, Einzelheiten dort.
// =============================================================================

import { fileURLToPath } from 'node:url';
import { pruefeLaeufer } from '../testing/laeufer-pruefung';

pruefeLaeufer({
  paket: fileURLToPath(new URL('../..', import.meta.url)),
  rlsTabelle: 'TcmsProgramm',
  policyTabelle: 'Mandant',
});

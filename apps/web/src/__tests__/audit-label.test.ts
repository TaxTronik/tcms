// Historie der Drawer: Jede Audit-Aktion, die der Dienst an Risiken und Kontrollen
// protokolliert, hat eine Beschriftung (sonst steht dort der technische Name), und
// keine Beschriftung gilt einer Aktion, die es nicht gibt.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KONTROLL_AUDIT_LABEL } from '../components/kontrollen/labels';
import { RISIKO_AUDIT_LABEL } from '../components/risiken/labels';

const DIENST = fileURLToPath(new URL('../../../../packages/service/src', import.meta.url));

const aktionen = [
  ...new Set(
    readdirSync(DIENST, { recursive: true, encoding: 'utf8' })
      .filter((d) => d.endsWith('.ts') && !/__tests__|\.test\.ts$|testhilfe/.test(d))
      .flatMap((d) => [
        ...readFileSync(join(DIENST, d), 'utf8').matchAll(
          /['"`](tcms\.[a-z0-9_]+\.[a-z0-9_]+)['"`]/g,
        ),
      ])
      .map((m) => m[1]!),
  ),
].sort();

describe('Audit-Beschriftungen der Historie', () => {
  it.each([
    ['tcms.risiko.', RISIKO_AUDIT_LABEL],
    ['tcms.kontrolle.', KONTROLL_AUDIT_LABEL],
  ])('%s*', (bereich, labels) => {
    expect(Object.keys(labels).sort()).toEqual(aktionen.filter((a) => a.startsWith(bereich)));
  });
});

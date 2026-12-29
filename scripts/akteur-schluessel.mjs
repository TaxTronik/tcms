#!/usr/bin/env node
// =============================================================================
// Erzeugt ein Ed25519-Schlüsselpaar für die Akteursbestätigung (ADR 0001 §3.2).
//
//   pnpm akteur:schluessel --aufrufer <name> --arten <ART>[+<ART>…] [--kid <kid>]
//
// Aufrufer und Akteursarten legen fest, wen der Schlüssel bestätigen darf
// (ADR 0001 §3.5), z. B. `--aufrufer kanzlei --arten KANZLEI+SYSTEM` oder
// `--aufrufer portal --arten MANDANT` (MANDANT nur allein); keine Vorgabe.
//
// Ausgabe: kid, Eintrag für TCMS_ACTOR_PUBLIC_KEYS (Tax-CMS) und privater
// Schlüssel (PKCS8-DER, base64) für die kanzleikonsole. Schreibt nichts auf die
// Platte; der private Schlüssel erscheint nur in dieser Ausgabe.
// =============================================================================

import { createHash, generateKeyPairSync } from 'node:crypto';

// Gleiche Regeln wie KidSchema, AufruferSchema, AKTEUR_ARTEN und ARTEN_NUR_ALLEIN
// in packages/contract; ein Test prüft die Ausgabe mit `parseSchluesselListe`.
const KID = /^[A-Za-z0-9._-]{1,64}$/;
const AUFRUFER = /^[a-z][a-z0-9-]{0,31}$/;
const ARTEN = ['KANZLEI', 'MANDANT', 'SYSTEM'];

function abbruch(meldung) {
  process.stderr.write(`${meldung}\n`);
  process.exit(2);
}

const args = process.argv.slice(2).filter((a) => a !== '--');
const optionen = new Map();
for (let i = 0; i < args.length; i += 2) optionen.set(args[i], args[i + 1]);
let kid = optionen.get('--kid');
const aufrufer = optionen.get('--aufrufer');
const arten = optionen.get('--arten')?.split('+') ?? [];
if (
  args.length !== optionen.size * 2 ||
  aufrufer === undefined ||
  arten.length === 0 ||
  [...optionen.keys()].some((o) => !['--aufrufer', '--arten', '--kid'].includes(o))
) {
  abbruch(
    'Aufruf: pnpm akteur:schluessel --aufrufer <name> --arten <ART>[+<ART>…] [--kid <kid>]\n' +
      `Akteursarten: ${ARTEN.join(', ')}`,
  );
}
if (!AUFRUFER.test(aufrufer)) abbruch('Aufrufer: 1–32 Zeichen aus a–z 0–9 -, Buchstabe vorn');
if (arten.some((a) => !ARTEN.includes(a)) || new Set(arten).size !== arten.length) {
  abbruch(`Akteursarten: ${ARTEN.join(', ')}, mit + verbunden, keine doppelt`);
}
if (arten.includes('MANDANT') && arten.length > 1) abbruch('MANDANT darf nur allein stehen');
if (kid !== undefined && !KID.test(kid)) abbruch('kid: 1–64 Zeichen aus A–Z a–z 0–9 . _ -');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const spki = publicKey.export({ format: 'der', type: 'spki' });
const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
// Standard-kid: Datum und Fingerabdruck des öffentlichen Schlüssels.
kid ??= `kk-${new Date().toISOString().slice(0, 10)}-${createHash('sha256')
  .update(spki)
  .digest('base64url')
  .slice(0, 8)}`;

process.stdout.write(
  [
    '# Neues Ed25519-Schlüsselpaar für die Akteursbestätigung (nichts wurde gespeichert).',
    `kid: ${kid}`,
    '',
    '# Tax-CMS: an TCMS_ACTOR_PUBLIC_KEYS anhängen (kommagetrennt):',
    `${aufrufer}:${kid}:${arten.join('+')}=${spki.toString('base64')}`,
    '',
    '# kanzleikonsole: privater Schlüssel (PKCS8-DER, base64). Nur im Secret-Speicher ablegen,',
    '# nie einchecken, nie loggen:',
    pkcs8.toString('base64'),
    '',
  ].join('\n'),
);

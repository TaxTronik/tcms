# Tax-CMS

Eigenständige Anwendung für ein Tax Compliance Management System nach IDW PS 980 n.F.,
Stufe 1 mit dem Branchenpaket **E-Commerce**. Kanzlei und Mandant arbeiten im selben System:
Risikoinventar mit Brutto/Netto-Bewertung, Kontrollmatrix mit Häufigkeit aus Governance-Typ
× Bruttoklasse, Kontrolldurchführung mit Nachweisen und Vier-Augen-Gegenzeichnung,
Feststellungen mit §-153-Würdigung, Ereigniseingang, Länder-Monitor, CMS-Beschreibung mit
Freigabe per E-Mail-Code und ein Mandantenportal.

> Stand: Umbau zum headless Dienst der kanzleikonsole (ADR 0001, `docs/adr/0001-headless-dienst.md`).
> Mandantentrennung per PostgreSQL-RLS, Rechte über den signierten Akteur und der Service-Kern
> (`packages/service`) stehen; `apps/web` ist die Demo-Oberfläche bis zur Portierung in die
> kanzleikonsole und wird nie produktiv ausgeliefert (siehe „Grenzen").

## Voraussetzungen

- Node.js 24 (`.nvmrc`; mindestens 24.11)
- pnpm 12.14.0 – `corepack enable` oder `npm install -g pnpm@12.14.0`
- Docker Desktop (für PostgreSQL 18, dasselbe Image per Digest wie CI; der Betrieb pinnt sein eigenes)

## Schnellstart (Windows, PowerShell)

```powershell
cd C:\Users\Rey\Documents\GitHub\tcms
docker compose up -d                 # PostgreSQL auf 127.0.0.1:5433, legt Rollen tcms_owner/tcms_app an
pnpm install
pnpm env:lokal                       # .env aus .env.example, Geheimnisse zufällig (siehe unten)
pnpm db:generate                     # Prisma-Client erzeugen
pnpm db:deploy                       # Migration einspielen (als tcms_owner, DATABASE_OWNER_URL)
pnpm db:seed                         # Demodaten im Demo-Tenant (Stichtag 16.10.2026)
pnpm dev                             # http://127.0.0.1:3100 (nur lokal erreichbar)
```

`pnpm env:lokal` legt die `.env` im Repo-Root aus `.env.example` an (bzw. ergänzt eine vorhandene)
und erzeugt `SESSION_SECRET` und `TCMS_CODE_SCHLUESSEL` mit `node:crypto`, wo der Wert fehlt, leer
oder ein Platzhalter ist. Vorhandene gültige Werte bleiben unverändert (ein neuer Code-Schlüssel ließe
offene Codes ablaufen); die Datei hat danach Modus 0600, und die Ausgabe nennt nur Namen, nie Werte.
Unter Windows gibt es keinen Modus 0600 (chmod setzt dort nur das Schreibschutz-Attribut): Den Zugriff
regeln die NTFS-Rechte des Verzeichnisses, das Repo gehört deshalb ins eigene Benutzerprofil; die
Ausgabe des Skripts sagt das, statt einen Modus zu behaupten. Das Skript bricht ab mit
`NODE_ENV=production`, wenn `.env` ein Symlink ist, wenn git sie (oder die Temporärdatei
`.env.tmp-…` des atomaren Schreibens) versioniert oder nicht ignoriert – `.gitignore` ignoriert jede
`.env*` außer `.env.example` –, oder wenn ein eigener Wert ungültig ist (nichts wird überschrieben). Für
`pnpm api` bleiben `TCMS_SERVICE_TOKENS` und `TCMS_ACTOR_PUBLIC_KEYS` von Hand zu setzen (siehe
„Dienst (headless)“).

`pnpm db:seed` setzt die Datenbank jedes Mal vollständig zurück (alle Tenants) und bricht mit
`NODE_ENV=production` ab. Bestehende Volumes aus der Zeit vor dem Umbau einmal löschen
(`docker compose down -v`), damit das Init-Skript die Rollen anlegt. Seit der Umstellung auf
PostgreSQL 18 nutzt `docker compose` ein neues Volume (`tcms-pg18`, Datenverzeichnis unter
`/var/lib/postgresql/18/docker`); das alte Volume mit den Daten von PostgreSQL 16 wird nicht
gelesen und lässt sich mit `docker volume rm <projekt>_tcms-pg` entfernen. Danach einmal
`pnpm db:deploy` und `pnpm db:seed`.

## Anmelden in der Demo

`/anmelden` zeigt eine Personenauswahl aus dem statischen Demo-Verzeichnis
(`packages/db/seeds/demo.ts`, feste UUIDs, ein fester Demo-Tenant). Daraus bildet die Demo je
Anfrage einen `Akteur` wie aus der Akteursbestätigung der kanzleikonsole: Kanzleipersonen erhalten
den Bezug (`cli`) zum Mandanten, um den es geht, mit Zuständigkeit (BT, Hauptbearbeitung) aus dem
Verzeichnis; Rollen der Mandantenseite kommen aus `MandantKontaktRolle`. Mit `NODE_ENV=production`
ist die Demo-Anmeldung immer verweigert (TS-01); `SESSION_SECRET` muss ein eigener Zufallswert
sein (`pnpm env:lokal` erzeugt ihn), bekannte Platzhalter weist die Demo ab (TS-02). Weil die
Anmeldung kein Passwort kennt, lauschen `pnpm dev` und `pnpm start` nur auf `127.0.0.1` (wie die
Datenbank, TS-11); die Demo nicht über `--hostname 0.0.0.0` im Netz freigeben. Sitzungen gelten nur im
laufenden Prozess: Abmelden beendet die Sitzung serverseitig, ein Neustart beendet alle.

| Person              | Rolle                                                                                  | gut für                                                                |
| ------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Leon Mustermann     | Kanzlei, Bearbeitung (alle Mandanten)                                                  | Durchführen, Einreichen, Triage – §-153 ist für ihn gesperrt           |
| StB Dr. Anna Muster | Berufsträgerin, Admin (Beispiel Outdoor, Beispiel Manufaktur, Beispiel Kaffeerösterei) | Gegenzeichnen, §-153-Würdigung, Freigaben als zweite Person, Audit-Log |
| StB Thomas Probe    | Berufsträger (Beispiel Wohnen, Beispiel Elektronik)                                    | Kanzlei-Review der Beispiel-Wohnen-Beschreibung                        |
| Jana Beispiel       | Beispiel Outdoor, Geschäftsführerin                                                    | Freigaben mit E-Mail-Code im Portal                                    |
| Murat Beispiel      | Beispiel Outdoor, Tax-Compliance-Beauftragter                                          | Kontrollaufgaben, Ereignis melden, Kenntnisnahme                       |
| Sabine Musterfrau   | Beispiel Outdoor, Buchhaltung                                                          | Bestätigung als zweite Person beim Mandanten                           |

Bestätigungscodes landen im **Postausgang (Entwicklung)** unter Administration; im Portal zeigt
die Freigaben-Seite im Entwicklungsmodus zusätzlich die letzte Nachricht an die angemeldete Person.
Eine Freigabe erteilt nur die adressierte Person (TS-06); Codefristen laufen auf echter Zeit.

## Demodaten

| Mandant                      | Zustand                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Beispiel Outdoor GmbH        | Phase 6, Wirksamkeitszeitraum Monat 4 von 6: Gegenzeichnungen offen, zwei überfällige Kontrollen, §-153-Würdigung F-2026-007 offen, neue Ereignisse, Beschreibung v1.2 beim Mandanten |
| Beispiel Wohnen GmbH         | Phase 4: Beschreibung v1.0 im Kanzlei-Review                                                                                                                                          |
| Beispiel Manufaktur UG       | Phase 3: Kontrollen ohne Designbeurteilung, Lieferschwelle bei 84 %                                                                                                                   |
| Beispiel Elektronik KG       | Phase 7: Wirksamkeitszeitraum 2025 abgeschlossen                                                                                                                                      |
| Beispiel Kaffeerösterei GmbH | noch kein Tax-CMS – Einrichtungsassistent starten                                                                                                                                     |

`TCMS_DEMO_TODAY=2026-10-16` legt das fachliche „Heute" der Demo-Uhr fest (nur `apps/web`; der
Dienst nutzt immer die echte Uhr). Audit-Zeitstempel sind immer echte Zeit. Leer lassen, damit die
Demo mit dem echten Datum rechnet. Über den Stichtag-Selektor (`?stand=JJJJ-MM-TT`) lassen sich frühere Stände
schreibgeschützt ansehen.

## Befehle

| Befehl                | Zweck                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| `pnpm env:lokal`      | lokale `.env` anlegen bzw. ergänzen (Geheimnisse zufällig, Modus 0600¹)   |
| `pnpm dev`            | Entwicklungsserver der Demo auf 127.0.0.1:3100                            |
| `pnpm build`          | Builds von `apps/web` (Next.js) und `apps/api` (Bundle `dist/server.mjs`) |
| `pnpm start`          | Produktionsserver der Demo                                                |
| `pnpm api`            | Dienst in der Entwicklung (tsx); Produktion: Image `tcms-api`             |
| `pnpm typecheck`      | TypeScript in allen Paketen                                               |
| `pnpm test`           | Fachlogik- und Rechtetests (Vitest)                                       |
| `pnpm db:diff`        | SQL einer Schemaänderung ausgeben (Vorlage einer neuen Migration)²        |
| `pnpm db:deploy`      | Migrationen einspielen                                                    |
| `pnpm db:seed`        | Datenbank leeren und Demodaten laden                                      |
| `pnpm image:pruefen`  | Dockerfile und Build-Kontext statisch prüfen                              |
| `pnpm vertrag:export` | Commit und SHA-256 der Vertrags- bzw. Domain-Dateien (`VENDOR.json`)      |

¹ Unter Windows ohne Modus; dort schützen die NTFS-Rechte des Verzeichnisses.

² Vergleicht `schema.prisma` mit der migrierten Datenbank aus `DATABASE_OWNER_URL` und endet bei
Unterschieden mit Exit 2 (CI verlangt nach den Migrationen einen leeren Abgleich). Neue Migrationen
entstehen von Hand: Ausgabe in `packages/db/prisma/migrations/<Zeitstempel>_<name>/migration.sql`
übernehmen, für neue Tabellen Eigentümer, RLS, Policy und Rechte ergänzen, dann `pnpm db:deploy`.
Der bisherige Dienst läuft beim Einspielen weiter: Eine Migration, die mehrere Tabellen sperrt, sperrt
sie zuerst gemeinsam mit kurzer Wartezeit und neuem Versuch (Muster `20261221050000_rls_tenant_je_abfrage`),
sonst verklemmt sie sich mit laufenden Anfragen und bricht ab. Die Wartezeit liegt unter
`deadlock_timeout` (Vorgabe 1 s), sonst bricht PostgreSQL laufende Anfragen ab; nur jeder fünfte Versuch
wartet länger, weil PostgreSQL einen Autovacuum, der die Sperre hält, erst danach beendet.
`prisma migrate dev` ist hier nicht vorgesehen: Es braucht eine Schattendatenbank, die `tcms_owner`
nicht anlegen darf (P3014), und spielt den Entwurf ohne diese Ergänzungen sofort ein.

## Datenbank

Mandantentrennung nach ADR 0001 §4: Jede Tabelle trägt `tenant_id`, PostgreSQL-RLS ist auf allen
Tabellen aktiv und erzwungen (`FORCE`), die Policy vergleicht `tenant_id` mit dem
Transaktionskontext `tcms.tenant_id`. Fremdschlüssel laufen über `(tenant_id, id)`, ein Verweis
auf ein Objekt eines anderen Tenants scheitert also schon in der Datenbank.

| Rolle        | Zweck                                         | Rechte                                                                                           |
| ------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `tcms_owner` | Eigentümer der Tabellen, Migrationen und Seed | kein Superuser, kein `BYPASSRLS` (auch der Seed arbeitet im Tenant-Kontext)                      |
| `tcms_app`   | Laufzeit (Dienst und Demo)                    | `NOBYPASSRLS`, nur DML; Audit nur `SELECT`/`INSERT`; `akteur_jti` nur `SELECT`/`INSERT`/`DELETE` |

- `packages/db/prisma/init/01_bootstrap.sql` legt beide Rollen idempotent an (als Superuser mit psql,
  vor der ersten Migration; Compose bindet das Verzeichnis als Init-Skript ein). Feste Passwörter =
  Rollenname, nur für Entwicklung und Tests. Attribute und Rechte stehen nur in `rollen.psql`, das auch
  der Produktions-Bootstrap des Images `tcms-migrate` einbindet (siehe „Betrieb").
- Verbindungen: `DATABASE_URL` (Laufzeit, `tcms_app`), `DATABASE_OWNER_URL` (Migration und Seed).
  `mitTenant` weist eine Laufzeitverbindung ab, deren Rolle Superuser ist, `BYPASSRLS` hat oder
  Tabellen besitzt; `pruefeLaufzeitverbindung()` prüft das beim Start des Dienstes.
- Zugriff nur über `mitTenant(tenantId, fn)` aus `@tcms/db`: prüft die UUID, öffnet eine Transaktion
  und setzt `tcms.tenant_id` transaktionslokal. Ohne Kontext sieht `tcms_app` keine Zeile. Ist der
  Kontext vor dem Commit umgesetzt, rollt `mitTenant` zurück (`TenantFehler`, Log ohne Details).
- RLS schützt nicht gegen beliebiges SQL der Laufzeitrolle (bekanntes Restrisiko, ADR 0001 §10).
  Raw-SQL daher nur als parametrisiertes Tagged Template; der statische Test
  `packages/db/src/__tests__/roh-sql.test.ts` verbietet `…RawUnsafe`, `Prisma.raw`, zusammengesetzte
  SQL-Texte und `set_config` außerhalb von `kontext.ts` (Implementierung) und `tenant.ts` (Bindung an
  `tcms.tenant_id`). Beide Dateien sind mit fibu geteilt bzw. dort nachgebildet (AGENTS.md).
- Audit: Hashkette je Tenant (Kettenversion 2), Advisory-Lock je Tenant, `(tenant_id, prevHash)`
  eindeutig. `schreibeAudit(tx, …)` nimmt den Tenant aus dem Kontext und vergibt unter der Sperre
  die Position `pos` (je Tenant lückenlos 1, 2, 3, …, `(tenant_id, pos)` eindeutig);
  `schreibeAuditFolge(tx, […])` hängt viele Einträge in Reihenfolge mit einer Sperre und einem INSERT
  an (sehr lange Folgen teilt Prisma auf; dieselbe Kette, derselbe Schreibweg; `mitAudit` nutzt sie).
  Der Zeitstempel entsteht unter der Sperre und folgt so der Position. Alle Ausgaben
  (Audit-Liste, Cursor, Kettenkopf, Kettenprüfung, Verläufe) nennen `pos`; der globale Schlüssel
  `seq` verlässt den Dienst nicht, weil Lücken darin fremde Audit-Aktivität verrieten (RT-03). Die
  Kettenprüfung verlangt zusätzlich lückenlose Positionen.
- Die Migrationshistorie beginnt mit `20261019000000_init` neu (kein Bestandsschutz).
  `20261019120000_welle2_nachtraege` ergänzt Spalten, Teilindizes, den Einfrier-Trigger der
  CMS-Beschreibung und den Schlüssel `(tenant_id, id)` für `Mandant` (keine neuen Tabellen; setzt
  eine Datenbank ohne Bestandsdaten voraus und scheitert sonst an NOT NULL/CHECK).
  `20261019200000_audit_pos` ergänzt die Audit-Position `pos` je Tenant (RT-03; ebenfalls ohne
  Bestandsdaten). `20261019230000_nachrichten_strukturiert` ergänzt den Postausgang um Mandant
  (Fremdschlüssel), Empfängerart, Vorlagendaten, Code und `verworfenAm` samt CHECKs (Stufe 4, ohne
  Bestandsdaten). `20261019234500_nachricht_unzustellbar` ergänzt `unzustellbarAm`/`unzustellbarGrund`
  (Enum) mit CHECKs: Grund genau bei „unzustellbar", zugestellt und unzustellbar schließen sich aus,
  kein Klartext danach. `20261020100000_portal_meldung_idempotenz` legt `PortalMeldungIdempotenz` an
  (Idempotenzschlüssel der Portal-Meldung, tcms-s10): `tenant_id`, RLS mit Policy `tcms_tenant`,
  eindeutig je Tenant, Mandant, Person und Schlüssel sowie je Ereignis, `tcms_app` nur SELECT, INSERT,
  DELETE. `20261117030000_verwerfen_antrag_ereignisnummer_je_programm` ergänzt `verwerfenAntragId`
  (UUID, Standardwert füllt auch bestehende Zeilen) an Feststellung und Ereignis und macht
  Ereignisnummern je Programm eindeutig (`(tenant_id, programmId, nummer)`; bestehende Nummern bleiben). `20261117050000_durchfuehrung_zurueckgewiesen_am` ergänzt `zurueckgewiesenAm` (letzte
  Zurückweisung, fachliche Zeit), damit historische Stichtage zwischen Einreichung und Zurückweisung
  „zur Gegenzeichnung" zeigen (Bestandszeilen bleiben NULL und behalten die frühere Ableitung).
  `20261221050000_rls_tenant_je_abfrage` formuliert alle Policies als
  `tenant_id = (SELECT tcms_aktueller_tenant())`: gleiche Wirkung, aber PostgreSQL ermittelt den Tenant
  einmal je Abfrage statt je Zeile; neue Tabellen verwenden dieselbe Form (Prüfung und DB-Test
  verlangen sie). `20261221070000_audit_mandantenbezug` ergänzt `AuditEvent` um die generierte Spalte
  `detailMandantId` mit Teilindex: Die Audit-Liste eines Mandanten liest damit nicht mehr das Audit der
  ganzen Kanzlei (schreibt die Tabelle einmal neu, wie `20261117070000_audit_durchfuehrungsbezug`).

DB-Tests (RLS je Tabelle aus dem Katalog, Rechte, Tenantgrenzen, Audit-Kette bei parallelen
Schreibern) laufen gegen eine migrierte Datenbank:

```bash
psql -U postgres -d <db> -f packages/db/prisma/init/01_bootstrap.sql
DATABASE_OWNER_URL=postgresql://tcms_owner:tcms_owner@localhost:5433/<db> pnpm db:deploy
DB_TESTS=1 \
  DATABASE_URL=postgresql://tcms_app:tcms_app@localhost:5433/<db> \
  DATABASE_OWNER_URL=postgresql://tcms_owner:tcms_owner@localhost:5433/<db> \
  pnpm --filter @tcms/db test
```

`DATABASE_SUPERUSER_URL` (optional) prüft zusätzlich die Abweisung einer Superuser-Verbindung.

Alle DB-Tests wie in CI (db, service mit den Red-Team-Tests, api, web) laufen nach `pnpm db:seed`
nacheinander mit `DB_TESTS=1 DATABASE_URL=… DATABASE_OWNER_URL=… pnpm -r
--workspace-concurrency=1 run test`; ohne `DB_TESTS=1` überspringen sie sich still.

Abweisungen der Datenbank prüfen alle DB-Tests über `@tcms/db/testhilfe`
(`packages/db/src/__tests__/db-fehler.ts`): `dbAbgewiesen(aufruf, regel.check('Tabelle', 'Name'))`
verlangt genau den SQLSTATE und die Meldung des Servers mit dem Namen der Regel und liest sie aus den
strukturierten Feldern (Prisma: `meta.driverAdapterError.cause`, `pg`: `code`). Die `message` eines
Prisma-Fehlers enthält einen Codeausschnitt der aufrufenden Stelle; ein `toThrow(/Muster/)` bestünde
auch, wenn das Muster nur dort steht oder eine andere Regel abweist. Der statische Test
`fehlerabgleich.test.ts` verbietet solche Abgleiche in allen Tests.

Die Web-DB-Tests (`DB_TESTS=1 pnpm --filter @tcms/web test`) laufen gegen eine geseedete Datenbank
mit `DATABASE_URL` und `DATABASE_OWNER_URL`. Sie legen ihre Fixtures selbst an bzw. räumen
verbrauchte Demodaten ab (Beispiel Kaffeerösterei wird vor dem Einrichtungstest über die Eigentümerrolle auf „ohne
Tax-CMS" zurückgesetzt) und sind damit wiederholbar.

## Aufbau

```
packages/domain   Fachlogik ohne I/O: Katalog E-Commerce, Bewertung, Häufigkeitsmatrix,
                  Statusmodelle, Phasen, Grundelemente, Formatierung (mit Tests)
packages/contract Vertrag mit der kanzleikonsole: Akteursbestätigung, Fehlercodes,
                  Endpunktregister mit allen Schemas (ADR 0001)
packages/db       Prisma-Schema, Migrationen (Init mit RLS), Rollen-Bootstrap, mitTenant,
                  Audit-Hashkette je Tenant, Seed, Migrationsläufer des Betriebs (betrieb/)
packages/service  Kern der Fachoperationen: Dienstkontext (Transaktion, Akteur, Uhr, Ports),
                  Rechte über den Akteur, mitAudit, Nachweis-Ablage des Dienstes
apps/api          HTTP-Dienst für die kanzleikonsole (Hono): Dienst-Token, Akteursbestätigung,
                  jti, Mandantenbindung, Routen über mitTenant (siehe „Dienst (headless)“)
apps/web          Next.js 16 (App Router, Server Components, Server Actions)
```

Verbindliche Arbeitsregeln (Audit, Vier-Augen, §-153, Stichtage, UI-Sprache): `AGENTS.md`.

## Dienst (headless)

`apps/api` ist der interne HTTP-Dienst für die kanzleikonsole (ADR 0001, Hono auf Node 24). Er hat
keine Anmeldung: Jede Anfrage an `/v1/*` trägt ein Dienst-Token und eine Ed25519-signierte
Akteursbestätigung (`X-TCMS-Akteur`), die an Methode, Pfad samt Query und Body-Hash gebunden ist.
Signieren und Prüfen liegen in `packages/contract` (`signiereAkteur`, `pruefeAkteur`), damit beide
Seiten denselben Code nutzen.

Reihenfolge je Anfrage (ADR 0001 §3.2): Methode und Pfad bekannt (sonst `404`/`405`) →
`Content-Length` vorab (`413`) → Dienst-Token → Body lesen mit gestreamter Grenze von 256 KiB
(`413`) → Akteursbestätigung samt Aufrufer und Akteursart des Schlüssels → `jti` einmalig →
Mandantenbindung → erst dann Query und JSON. Ohne
gültiges Dienst-Token liest der Dienst kein Body-Byte und schließt die Verbindung.

```bash
# Schlüsselpaare für die Akteursbestätigung (schreibt nichts):
pnpm akteur:schluessel --aufrufer kanzlei --arten KANZLEI+SYSTEM
pnpm akteur:schluessel --aufrufer portal --arten MANDANT
pnpm api                               # Dienst auf HOST:PORT, Standard 0.0.0.0:3200
```

| Variable                 | Inhalt                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TCMS_SERVICE_TOKENS`    | Dienst-Tokens `<aufrufer>:<token>`, kommagetrennt, Token je ≥ 32 Zeichen (z. B. `openssl rand -base64 48`)                                                         |
| `TCMS_CODE_SCHLUESSEL`   | Schlüssel der Bestätigungscodes (HMAC-SHA-256), kommagetrennt, Regeln wie die Tokens, nie gleich einem Token; der erste signiert (z. B. `openssl rand -base64 32`) |
| `TCMS_ACTOR_PUBLIC_KEYS` | `<aufrufer>:<kid>:<Akteursarten>=<base64 SPKI-DER>`, kommagetrennt, nur Ed25519 (Ausgabe von `pnpm akteur:schluessel`)                                             |
| `DATABASE_URL`           | Laufzeitrolle `tcms_app`; Start verweigert bei Superuser, BYPASSRLS oder Tabelleneigentum                                                                          |
| `HOST`, `PORT`           | Bindung, Standard `0.0.0.0` und `3200`; nur im internen Netz erreichbar machen                                                                                     |
| `TCMS_LOG_LEVEL`         | optional `info` (Standard), `warn` oder `error`; andere Werte verhindern den Start                                                                                 |

**Aufrufer** (ADR 0001 §3.5): Jeder Prozess der kanzleikonsole hat einen Namen, ein eigenes Token und
einen eigenen Schlüssel; der Schlüssel bestätigt nur die Akteursarten in seinem Eintrag. Der Schlüssel
des Portals trägt `MANDANT` (nur allein erlaubt), der der Kanzleiprozesse `KANZLEI+SYSTEM`. Passen Token,
Schlüssel und Akteursart nicht zusammen, antwortet der Dienst `403 ZUGANG_NICHT_ZUGELASSEN` und
schreibt eine Warnung mit dem Grund ins Log. Ein Eintrag ohne Aufrufer oder Akteursarten verhindert den
Start. `/v1/health` steht dem Portal nicht offen.

Der Dienst prüft die Konfiguration beim Start und startet nicht bei fehlenden Werten, Platzhaltern
(`.env.example`), doppelten Einträgen oder anderen Schlüsseltypen; mit `NODE_ENV=production` auch
nicht mit bekannten Standardpasswörtern. Danach prüft er mit `pruefeLaufzeitverbindung()` aus
`@tcms/db`, dass `DATABASE_URL` weder Superuser noch `BYPASSRLS` noch Tabelleneigentümer ist. Den
Mandantenkontext setzt nur `mitTenant` aus `@tcms/db`; der Dienst nutzt `pg` direkt nur für
`akteur_jti` und den Ping von `/v1/health` (ohne Tenant). `/v1/health` meldet `datenbank: "fehler"`
auch, wenn der Pool der Fachanfragen blockiert ist (seit 60 s keine Antwort der Datenbank,
`pruefeLaufzeitpool` aus `@tcms/db`); bloße Überlast meldet es nicht. Dazu nennt es den
`vertragsstand`: den Inhaltshash von `packages/contract/src` ohne Tests, den der Build bestimmt
(`apps/api/src/vertragsstand.ts`). Die kanzleikonsole vergleicht ihn mit ihrer Kopie des Vertrags
und sagt, welche Seite älter ist. `TCMS_DEMO_TODAY` wirkt im Dienst nicht.

Start fehlgeschlagen heißt Exit 1 mit einer JSON-Zeile ohne Werte. Auf `SIGTERM` nimmt der Dienst
keine Verbindungen mehr an, lässt laufende Anfragen höchstens 20 s zu Ende laufen und endet dann
(Exit 0). Die Frist gilt für Anfragen und Aufräumen (jti, Pool) zusammen; nach Fristablauf schließt
der Dienst alle Verbindungen, gibt dem Aufräumen höchstens 2 s und endet mit Exit 1. Langsame
Clients: Header nach höchstens 10 s, ganze Anfrage nach 30 s (`408`, Prüfraster 1 s), höchstens
1 024 gleichzeitige Verbindungen (`apps/api/src/verbindung.ts`).

Portfolio und Arbeitskorb lesen viele Mandanten auf einmal: Je Prozess laufen höchstens zwei solche
Anfragen gleichzeitig, bis zu acht warten höchstens 6 s, ohne eine Poolverbindung zu belegen. Danach
antwortet der Dienst `503 ZEITLIMIT` mit `Retry-After` (Log: `TOR_VOLL` bzw. `TOR_WARTEZEIT`; Werte und
Messung in `apps/api/src/tor.ts`, ADR 0001 §4).

**Endpunktregister.** Jeder Endpunkt steht genau einmal in `packages/contract/src/endpunkte.ts`
(`ENDPUNKTE`: Methode, Pfadmuster, zugelassene Akteursarten `akteure`, `mandantenbezogen`, Schemas für
Pfadparameter, Query, Body und Antwort, Erfolgsstatus; `portal` ist aus `akteure` abgeleitet). Jede nicht
zugelassene Akteursart erhält `404` (ADR 0001 §3.4); Portal-Endpunkte (`…/portal/…`) lassen nur
Mandantenkontakte zu, `/v1/ich` beide Personenarten. Die Routen in `apps/api/src/routen/*` liefern nur Handler
(`r.endpunkt(ENDPUNKTE.risikoLesen, …)`); beim Start vergleicht der Dienst seine Routentabelle mit dem
Register und startet bei jeder Abweichung nicht. Die API-Tests prüfen jede Antwort gegen den Vertrag
(`apps/api/src/__tests__/vertrag.ts`). Die kanzleikonsole kann ihren Client direkt aus einem Eintrag
speisen.

**Rotation mit Überlappung**

- Dienst-Token: neuen Token desselben Aufrufers an `TCMS_SERVICE_TOKENS` anhängen und Dienst neu starten, kanzleikonsole
  auf den neuen Token umstellen, alten Token entfernen und Dienst erneut starten.
- Schlüssel: `pnpm akteur:schluessel` mit Aufrufer und Akteursarten wie bisher, öffentliche Zeile an `TCMS_ACTOR_PUBLIC_KEYS` anhängen und
  Dienst neu starten, kanzleikonsole mit neuem `kid` und privatem Schlüssel signieren lassen, nach
  mindestens 120 s (höchste Lebensdauer einer Bestätigung) den alten Eintrag entfernen.
- Code-Schlüssel (Hinweis H5 aus RT4): neuen Schlüssel **vorn** in `TCMS_CODE_SCHLUESSEL` einfügen
  (`NEU,ALT`) und Dienst neu starten – neue Codes trägt der neue Schlüssel, offene Codes prüft weiter
  der alte. Nach mindestens 7 Tagen (Gültigkeit eines Codes) den alten Eintrag entfernen und neu
  starten. Ein Code, dessen Schlüssel nicht mehr in der Liste steht, gilt als abgelaufen (Neuanforderung,
  kein Fehlversuch). Der Schlüssel steht nie in der Datenbank; dort liegen nur der HMAC und die
  abgeleitete Kennung (`codeSchluesselId`). Codes aus der Zeit vor dem Schlüssel (SHA-256 ohne
  Kennung) gelten ebenso als abgelaufen.

**Beispiel einer Anfrage (kanzleikonsole, Platzhalter statt Werten)**

```ts
import { randomBytes } from 'node:crypto';
import { bodySha256, parsePrivatenSchluessel, signiereAkteur } from '@tcms/contract';

const schluessel = { kid: '<kid>', privateKey: parsePrivatenSchluessel('<PKCS8 base64>') };
const pfad = `/v1/mandanten/${mandantId}/<endpunkt>`; // kanonisch: keine `..`, `//`, `%2F`
const body = new TextEncoder().encode(JSON.stringify(eingabe)); // genau diese Bytes senden
const jetzt = Math.floor(Date.now() / 1000);
const akteur = signiereAkteur(
  {
    iss: 'kanzleikonsole',
    aud: 'tcms',
    iat: jetzt,
    exp: jetzt + 60,
    jti: randomBytes(16).toString('base64url'),
    tnt: tenantId,
    sub: mitarbeiterId,
    knd: 'KANZLEI',
    nam: anzeigename,
    rol: { adm: false, bt: true },
    cli: { id: mandantId, bt: true, hb: false },
    req: { m: 'POST', p: pfad, b: bodySha256(body) },
  },
  schluessel,
);
await fetch(`<interne-url>${pfad}`, {
  method: 'POST',
  headers: {
    authorization: 'Bearer <dienst-token>',
    'x-tcms-akteur': akteur,
    'content-type': 'application/json',
  },
  body,
});
```

Antworten: `{ ok: true, daten }` bzw. `{ ok: false, fehler: { code, meldung?, felder?, grund?, konflikt? } }`;
`grund` steht genau bei `403 NICHT_BERECHTIGT` (feste Liste `VERWEIGERUNG_GRUENDE`, je Wert eine
Rechtefunktion, nie bei `404`). `konflikt` (feste Liste `KONFLIKT_GRUENDE`) steht an jedem `409` der
Endpunkte, deren Registereintrag `konflikte` nennt (Code anfordern und Freigeben im Portal sowie die
Portal-Meldung), und sonst
nie; `fehlerSchemaFuer(ENDPUNKTE.<name>)` prüft das, der Dienst antwortet bei einer Abweichung
`500 INTERN`. Jeder
Fehler bei Token, Bestätigung oder `jti` ergibt dieselbe Antwort `401 NICHT_AUTHENTIFIZIERT` (mit
`Connection: close`); der Grund steht nur im Log (JSON-Zeilen auf stdout, mit Request-ID, ohne
Header-Werte und Bodys; bei `500 INTERN` nur Name, Code und SQLSTATE des Fehlers, nie Meldung
oder Stack). Fremde Mandanten und nicht kanonische Pfade ergeben `404`.
`GET /v1/health` braucht nur das Dienst-Token, `GET /v1/ich` liefert den abgeleiteten Akteur
(Vertragstest; nur Personen).

**Systemakteur (Stufe 4).** Für Arbeit ohne Person (Zustell-Worker) signiert die kanzleikonsole
`knd: 'SYSTEM'` mit `sub` = feste UUID des Dienstnutzers je Tenant und `nam` = Bezeichnung, ohne `rol`
und ohne `cli`. Er erreicht ausschließlich die drei Nachrichten-Endpunkte (`akteure: ['SYSTEM']`); jeder
andere Endpunkt antwortet `404`, und keine Person – auch kein Admin – erreicht die Nachrichten-Endpunkte.
Im Audit steht er als `System: <nam>` mit `detail.systemakteur: true`.

**Endpunkte Lesepfade und Verwaltung** (Rechte prüft `packages/service`; Personen nur als IDs, Namen
und Zuständigkeit ergänzt die kanzleikonsole):

| Methode | Pfad                                                         | Recht                                                                                                |
| ------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| GET     | `/v1/mandanten/:mandantId/kontext?stand=`                    | Kanzleiperson mit `cli`; vertrauliche Feststellungen maskiert (RT-01)                                |
| POST    | `/v1/portfolio`                                              | Kanzleiperson; Body `{ mandantIds, bt?, hb? }` (≤ 5 000 je Liste, ≤ 6 700 zusammen, ADR §3.3)        |
| POST    | `/v1/arbeitskorb`                                            | wie Portfolio; Zuständigkeit nur aus `bt`/`hb` der Liste                                             |
| GET     | `/v1/mandanten/:mandantId/portal/uebersicht`                 | Mandantenkontakt mit aktiver Rolle (`portal: true`)                                                  |
| PUT     | `/v1/mandanten/:mandantId`                                   | `kannBearbeiten`; Anker anlegen/aktualisieren, auditiert                                             |
| GET     | `/v1/mandanten/:mandantId/kontakte`                          | Kanzleiperson mit `cli`; `rechte.bearbeiten` wie PUT                                                 |
| PUT     | `/v1/mandanten/:mandantId/kontakte`                          | `kannBearbeiten`; Rollen eines Kontakts setzen/deaktivieren, auditiert                               |
| GET     | `/v1/audit?programmId=&mandantId=&aktion=&nach=&vor=&limit=` | Admin/Partner; höchstens 500 je Seite; Cursor = Position `pos`; Vertrauliches lesbar (§ 5, tcms-s12) |
| POST    | `/v1/audit/pruefen`                                          | Admin/Partner; Kette seitenweise, Zeitbudget 20 s, Fortsetzung `ab`                                  |

Im Arbeitskorb nennt `vierAugen` das Verwerfen eines Ereignisses (`EREIGNIS_VERWERFEN`) nur, wenn die
Person es jetzt bestätigen kann, und das Verwerfen einer Feststellung (`VERWERFEN`) nur, wenn sie es
bestätigen darf: zuständige zweite Person, bei Auswirkung nicht „NEIN“ zusätzlich mit `kannWuerdigen`.
Offene Maßnahmen verhindern das Bestätigen, nicht das Ablehnen; der Antrag bleibt dann im Arbeitskorb.
Beantragt die zuständige Berufsträgerin selbst, bestätigt bei Auswirkung nicht „NEIN“ nur die
Kanzleileitung mit Berufsträgerschaft; ohne eigene Zuständigkeit sieht sie den Antrag nur an der Feststellung.

Der Filter `mandantId` des Audits nimmt alle Einträge des Mandanten auf, auch solche ohne Programm: zum
Mandantenanker, mit `detail.mandantId` (z. B. Kontaktrollen vor dem Einrichten) und zu Nachrichten an den
Mandanten; der Sammeleintrag `tcms.nachricht.abgerufen` (Nachrichten mehrerer Mandanten) gehört zu keinem.
`mandantId` je Eintrag folgt derselben Zuordnung.

Das Audit zeigt Einträge zu vertraulichen Feststellungen und ihren Maßnahmen nur Personen, die die
Feststellung lesen dürfen (`kannVertraulichLesen` mit dem `cli` der Anfrage, tcms-s11, ADR 0001 §5.1). Die
Kanzleileitung (Admins/Partner) liest alles, auch ohne `cli`: alle Einträge mit Namen, Personen-IDs, Detail
und allen Hashes (Produktentscheidung vom 21.10.2026, tcms-s12, ADR 0001 §5). Weil heute nur sie das Audit
liest, enthält die Liste derzeit keine maskierten Einträge. Für einen künftigen Lesepfad anderer Personen
bleibt die Maskierung erhalten: Ein solcher Eintrag ist dann
`{ maskiert: true, pos, at, aktion, objektTyp, objektId, programmId, mandantId, akteurArt, vertraulich: true }`
ohne Namen, Personen-IDs, Detail und Hashes; lesbare Einträge tragen `maskiert: false`. Ab der ersten für
den Lesenden maskierten Position sind `prevHash`, `hash` und `kopf.hash` `null`, weil jeder spätere Hash vom
maskierten Inhalt abhängt und geratene Inhalte bestätigen ließe. Die Hashkette selbst und
`POST /v1/audit/pruefen` rechnen über die vollständigen Einträge; die Prüfung gibt keine Inhalte aus.

Der Kontext rechnet die Zahlen der Prüfungsvorbereitung (`zeitraum`, nur mit Wirksamkeitszeitraum):
Durchführungen zählen, wenn ihre Fälligkeit im Zeitraum liegt (mit 60 Tagen Nachlauf), planmäßige
auch, wenn ihre Periode darin endet (nachgeplante Perioden werden erst ab dem Tag der Planung fällig);
für Zusatz- und Nachkontrollen und für Nachträge zählt allein die Fälligkeit. Dazu
`ohneDurchfuehrung` (Codes wiederkehrender Kontrollen ohne jede – auch geplante – nicht entfallene
planmäßige Durchführung; Zusatzkontrollen und Nachträge schließen die Lücke nicht; leer, solange der
Zeitraum zum Stand nicht begonnen hat), `nachweise` (Nachweise abgeschlossener Durchführungen) und
`entfallen`. Feststellungen gehen nicht ein.

Rechte-Kennzeichen für die Oberfläche berechnet der Dienst mit denselben Rechtefunktionen wie die
Schreiboperationen: Kontext `rechte` (`bearbeiten`, `wuerdigen`) und `mandant.rechte.bearbeiten` (Anker
pflegen), beide im historischen Stand `false`; `GET …/kontakte` liefert `rechte.bearbeiten` (Rollen setzen).
Rollen gelten je Mandant: `PUT …/kontakte` prüft nicht, ob die Kontakt-ID bei einem anderen Mandanten
Rollen hat (früher `409`, ein Existenz-Orakel, RT4-T-07); die Bindung Kontakt → Mandant hält die
kanzleikonsole (`cli`), und Rollen bei einem anderen Mandanten verleihen nichts.
Risikoinventar (`GET …/risiken`), Kontrollmatrix (`GET …/kontrollen`) und Länder-Monitor (`GET …/laender`)
tragen `rechte: { bearbeiten }` aus derselben Quelle wie ihre Schreiboperationen (`kannBearbeiten`), im
historischen Stand und ohne Programm `false`.
Die Durchführung (Kanzlei und Portal-Aufgabe) liefert je Handlung `{ erlaubt, grund, verweigerung }`:
`verweigerung` ist der `grund` des `403`, den die Operation liefern würde, `null` bei Erlaubnis oder wenn
nur der Zustand entgegensteht (`409`).

**Endpunkte Kontrolldurchführung** (`durchfuehrung`, Pfade unter `/v1/mandanten/:mandantId/`;
Rechte prüft `@tcms/service`, nicht Sichtbares ergibt `404`, fehlendes Recht `403` mit Grund, ein
nicht erlaubter oder gleichzeitig geänderter Status `409`, Mängel beim Einreichen `400` mit
`felder.maengel`):

| Methode | Pfad                                                                                         | Recht                                                                   |
| ------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| GET     | `durchfuehrungen/:id?stand=`                                                                 | Kanzlei mit Bezug (`kannLesen`); Rechte als Flags (Text und Grund)      |
| POST    | `durchfuehrungen/:id/beginnen`, `…/speichern`, `…/einreichen`                                | zugewiesene Person oder Vertretung                                      |
| POST    | `durchfuehrungen/:id/nachweise` (201), `…/nachweise/:n/entfernen`                            | zugewiesene Person; Entfernen nur vor der Einreichung                   |
| POST    | `durchfuehrungen/:id/zurueckweisen`, `…/gegenzeichnen`                                       | Gegenzeichnung bzw. zuständige BT, nie Beteiligte (Vier-Augen)          |
| POST    | `durchfuehrungen/:id/entfallen/beantragen`                                                   | zugewiesen oder `kannBearbeiten`                                        |
| POST    | `…/entfallen/freigeben`, `…/entfallen/ablehnen`                                              | `kannWuerdigen`, nie die antragstellende Person (zurückziehen darf sie) |
| POST    | `durchfuehrungen/:id/nachtrag` (201)                                                         | zugewiesen oder `kannBearbeiten`, nur abgeschlossene ohne Nachtrag      |
| GET     | `nachweise/:n`                                                                               | Kanzlei mit Bezug                                                       |
| GET     | `nachweise?dokumentId=` (Abgleich der kanzleikonsole; auch entfernte, nur ID/Durchführung)   | Kanzlei mit Bezug (Leserecht); fremde/unbekannte Dokument-ID: leer      |
| GET     | `portal/aufgaben`, `portal/aufgaben/:id?stand=`, `portal/anlagen/:n`                         | Kontakt: GV/TCB alle Mandanten-Aufgaben, sonst zugewiesene              |
| POST    | `portal/aufgaben/:id/speichern`, `…/einreichen`, `…/anlagen` (201), `…/anlagen/:n/entfernen` | zugewiesene Person oder Vertretung                                      |
| POST    | `portal/aufgaben/:id/zurueckgeben`, `…/bestaetigen`                                          | zweite Person beim Mandanten, nicht beteiligt                           |

Ein Nachtrag entsteht nur zur letzten Fassung: Besteht zu einer Durchführung schon ein nicht
entfallener Nachtrag, antwortet der Dienst `409`; die nächste Korrektur gehört zu diesem Nachtrag.

Nachweise sind Verweise der kanzleikonsole (`{ verweis: { dokumentId (UUID), dateiname, mime,
groesse, sha256 } }`); eine Dokument-ID gehört je Mandant zu genau einem Inhalt. Ob das Dokument zum
Mandanten gehört, prüft die kanzleikonsole; eine Dokument-ID eines anderen Mandanten gilt wie eine
unbekannte (kein Existenz-Orakel, Hinweis H3 aus RT4). Im Portal gelten für Anlagen dieselben
Dateitypen und dieselbe Größengrenze wie für Portal-Meldungen; je Durchführung höchstens
`DF_MAX_NACHWEISE` aktive und `DF_MAX_NACHWEIS_VERWEISE` Verweise insgesamt (`409`).
Zuständigkeit offener Durchführungen (Partei, durchführende Person, Vertretung, Gegenzeichnung)
kommt aus dem aktuell gültigen Kontrollstand – ein Zuständigkeitswechsel wirkt sofort, auch auf
begonnene und eingereichte Durchführungen; Schritte, Kennzahlen und Mindestnachweise bleiben am
geplanten Stand, abgeschlossene Durchführungen behalten den Stand ihrer Durchführung.
Die Designbeurteilung im Detail (`kontrolle.design`, `designVon`, `designAm`) gehört der Kontrolle, nicht
dem geplanten Stand (`version`): offene Durchführungen nennen die gültige, abgeschlossene und entfallene
die bei ihrem Abschluss gültige.
Speichern und Einreichen nehmen den gesehenen Stand `bisher` (Merkmal `inhalt` aus Detail,
Kontrollaufgabe oder Speichern), Gegenzeichnen und Bestätigen beim Mandanten die geprüfte Fassung
`bisher` (Merkmal `fassung`: Inhalt und aktive Nachweise), Entfallen freigeben den gesehenen Antrag
`antrag` (`entfallenAntrag` im Detail); weicht er ab, `409`. Solange ein Entfallen-Antrag offen ist, wird
nicht durchgeführt (Beginnen, Speichern, Nachweise, Einreichen `409`).
Einzeilige Texte (`einzeilig`: Mandantenname, Rechtsform, Kontaktfunktion, alle Titel und Namen
einschließlich der Vorlagendaten von Nachrichten und der Namen eingefrorener Beschreibungen,
Teilbereich und Bezeichnungen des Geschäftsprofils – RT4-T-03; Steuerart und Zeitraum
betroffener Erklärungen und die Quellangabe einer Feststellung – tcms-s10; jedes freie Textfeld außer
den mehrzeiligen Freitexten, `MEHRZEILIG` in `eingabetexte.test.ts`) und Dateinamen
(Nachweis, Ereignis-Anlage) folgen einer Zeichenregel (`UNZULAESSIGE_ZEICHEN`,
`DATEINAME_UNZULAESSIG` in `packages/contract/src/bereiche/lesepfade.ts`), gebildet aus
Unicode-Eigenschaften (`UNZULAESSIG_KLASSE`: `\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cs}`,
RT4-T-01): abgewiesen werden Steuerzeichen (auch TAB, CR, LF), alle Formatzeichen (Richtung,
Nullbreite, weiches Trennzeichen, Tag-Zeichen), Zeilen-/Absatztrenner, alles standardmäßig
Unsichtbare (Füller, Variantenselektoren, unsichtbare kombinierende Zeichen) und einzelne Surrogate;
in Dateinamen zusätzlich `/` und `\`. Derselbe Ausdruck prüft im statischen Repo-Test die
versionierten Dateien (dort TAB und LF erlaubt). Der Dienst prüft Dateinamen mit derselben Regel. Antworten
mit gespeicherten Ereignis-Anlagen (Detail `anlagen`, `ereignisAnlageLesen`) prüfen nur die frühere
Regel (`DATEINAME_GESPEICHERT_UNZULAESSIG`: Steuerzeichen, Pfadtrenner, Einbettung/Überschreibung,
Isolierung), damit früher gemeldete Anlagen lesbar bleiben; Anzeigen behandeln Dateinamen immer als
reinen Text.
Mehrzeilige Freitexte (Begründungen, Kommentare, Sachverhalte, Abschnittstexte der Beschreibung) prüfen
die Basisregel (`mitTextBasis`, `freitext`): kein NUL, keine einzelnen Surrogate und keine expliziten
Richtungssteuerzeichen (Einbettung und Überschreibung U+202A–U+202E, Isolierung U+2066–U+2069; Meldung
„Unzulässige Zeichen“). Zeilenumbruch, TAB, ZWJ und Variantenselektoren (Emoji) sowie LRM/RLM bleiben
erlaubt; Anzeigen sollen Freitexte dennoch isolieren (`dir="auto"`, `bdi`). Gespeicherte Texte in Antworten
(Entwurf des Assistenten, Abschnitte und Snapshots der Beschreibung) prüfen nur die Länge, damit
Altbestand lesbar bleibt.
Die Prüfung einer Durchführung (`pruefung`, Kanzlei-Detail, Portal-Aufgabe, Speichern) liefert je
Kennzahl die vom Dienst berechneten Werte (`kennzahlen`: erfasster Wert bzw. Differenz a − b, Abweichung
gegen Soll, Toleranzlage) – dieselbe Rechnung wie beim Einreichen.

**Risikoinventar, Kontrollmatrix, Geschäftsprofil** (`apps/api/src/routen/risiken-kontrollen.ts`,
nur Kanzleipersonen mit `cli.id` = Mandant; Lesen mit `?stand=YYYY-MM-DD`, Schreiben ohne Stichtag):

| Methode | Pfad unter `/v1/mandanten/:mandantId`                                                           | Recht                                   |
| ------- | ----------------------------------------------------------------------------------------------- | --------------------------------------- |
| GET     | `/risiken`, `/risiken/:risikoId`                                                                | Lesen                                   |
| POST    | `/risiken/:risikoId/neu-bewerten`, `…/bewertung-bestaetigen`                                    | Bearbeiten, gesehener Stand (`standId`) |
| POST    | `/risiken/:risikoId/uebersteuerungen` (201)                                                     | Bearbeiten                              |
| POST    | `/uebersteuerungen/:uebersteuerungId/entscheiden`                                               | Bearbeiten, zweite Person               |
| POST    | `/uebersteuerungen/:uebersteuerungId/aufheben`                                                  | Bearbeiten, Begründung                  |
| POST    | `/risiken-freigabe/einreichen`, `/risiken-freigabe/freigeben`                                   | Bearbeiten; Freigabe zweite Person      |
| POST    | `/risiken/:risikoId/zurueckweisen`                                                              | Bearbeiten, zweite Person               |
| POST    | `/risiken/:risikoId/akzeptanz-anfordern` (201)                                                  | Bearbeiten; Empfänger aktive GV         |
| GET     | `/kontrollen`, `/kontrollen/:kontrolleId`                                                       | Lesen                                   |
| POST    | `/kontrollen/:kontrolleId/design`, `…/abweichung`, `…/abweichung/aufheben`, `…/verantwortliche` | Bearbeiten, `standId`                   |
| POST    | `/kontrollen/:kontrolleId/abweichung/entscheiden`                                               | Bearbeiten, zweite Person, `standId`    |
| GET     | `/profil`                                                                                       | Lesen                                   |
| POST    | `/profil` (`profilStandId`), `/profil/risiko-aufnehmen` (201)                                   | Bearbeiten                              |
| POST    | `/profil/risiko-ablehnen` (`profilStandId`)                                                     | Bearbeiten, Begründung ≥ 30 Zeichen     |
| POST    | `/programm/wirksamkeitszeitraum/fortsetzen`                                                     | Bearbeiten, gesehenes Ende (`bisher`)   |

Versionierte Änderungen beruhen auf dem gesehenen Stand: Ist inzwischen ein anderer Stand gültig,
antwortet der Dienst mit `409 KONFLIKT`; gleichzeitige Entscheidungen wirken genau einmal.
„Ablehnen“ durch die beantragende Person zieht einen offenen Antrag (Übersteuerung,
Frequenzabweichung) zurück; freigeben darf sie nicht. Die Entscheidung über eine Frequenzabweichung
nennt zusätzlich die gesehene Mindestfrequenz (`mindestBisher`, aus `ableitung.mindest`): Hat eine
Neubewertung sie inzwischen geändert, ergibt die Freigabe `409` und der Antrag bleibt bestehen. Eine Übersteuerung gilt nur für den
berechneten Wert, gegen den sie freigegeben wurde: Ändert er sich (Neubewertung, Designbeurteilung,
Betrieb der Kontrollen), ist sie `ueberholt` und es gilt der berechnete Wert; die Freigabe eines
Antrags mit inzwischen anderem berechneten Wert ergibt `409`. Die Inventarfreigabe nennt je Risiko
den gesehenen Stand (`risiken: [{ risikoId, standId }]`); ein inzwischen neu bewertetes Risiko wird
übersprungen. Eine Neubewertung mit geänderten Werten zieht eine offene Risikoakzeptanz zurück.
Kontrollen (Kontrollmatrix, Kontrolldetail und Kontext) tragen neben `pflichtattributeOk` die Liste
`pflichtattributeLuecken` (feste Texte `PFLICHTATTRIBUT_LUECKEN`: Ziel, Schritte, Nachweisanforderung,
durchführende Person, verschiedene Vertretung, Gegenzeichnung bei Schlüsselkontrollen); beide Felder
kommen aus derselben Regel, `pflichtattributeOk` ist genau bei leerer Liste `true`.
`…/verantwortliche` nimmt zusätzlich die gesehene Seite `partei` (`KANZLEI`/`MANDANT`): Die Personen
werden gegen sie geprüft, und unter der Zeilensperre muss sie zum Kontrollstand passen (sonst `409`);
`gegenzeichnungMandant` nur bei `partei: 'MANDANT'` (sonst `400`).

Offene Risikovorschläge (Kontext `vorschlaege`, `vorschlaegeOffen` der Risikoliste, Phase 2, Profil)
folgen aus dem zum Stichtag gültigen Profil gegen das Inventar: Nach einer Profiländerung steht das
Programm wieder in Phase 2, bis jeder neue Vorschlag aufgenommen oder begründet abgelehnt ist. Ein
offener Vorschlag hat im Kontext noch keine Risikozeile (`id: null`).

Der Wirksamkeitszeitraum entsteht mit Version 1; mit ihm endet die Planung. „Fortsetzen“ verlängert
ihn (`{ bisher, wirksamBis }`, höchstens drei Jahre je Fortsetzung, der Beginn bleibt) und plant die
aktiven Kontrollen mit ihrer geltenden Frequenz weiter; schon verstrichene Perioden entstehen mit, ihre
Frist beginnt heute. Historische Stichtage zeigen das damalige Ende. Ohne Fortsetzung zählt ein
früheres „ohne Befund“ nur, bis die nächste Durchführung des Turnus überfällig wäre: Danach steht die
Kontrolle auf `betrieb: KEINE` (kein Abschlag im Netto) und nennt `turnusVerstrichenSeit`; das
Grundelement Programm führt die Zahl als Lücke. Eine Kontrolle mit Turnus, für die nie eine
planmäßige Durchführung geplant war (etwa nach dem Ende aufgenommen), bleibt ebenso auf `KEINE`, auch
nach einer Zusatzkontrolle ohne Befund; deren Befund oder Verzug zählt. Ohne Turnus zählt die jüngste
Prüfung, auch nach einem Wechsel vom Turnus zur Prüfung bei Anlass: Eine spätere ohne Befund löst einen
Befund (die Feststellung bleibt offen) oder Verzug ab, die Nachkontrolle zu einem Befund diesen aber nur,
solange sie das Schließen erlaubt. Eine überfällige letzte planmäßige bleibt überfällig, bis sie erledigt
ist, und ein danach festgestellter Befund bleibt sichtbar, auch der einer älteren Durchführung. Nach der
Rückkehr zum Turnus zählt wieder die letzte planmäßige: Ihr Befund und ein Befund oder Verzug bei Anlass,
den nur eine weitere Prüfung bei Anlass abgelöst hatte, gelten dann bis zur nächsten planmäßigen ohne
Befund. Historische Stichtage rechnen mit dem damaligen Turnus.

**Feststellungen, Ereignisse, Portal-Meldung, Länder-Monitor** (Pfade unter
`/v1/mandanten/{mandantId}`; Vertrag in `packages/contract/src/bereiche/feststellungen-ereignisse.ts`).
Lesende Endpunkte nehmen `?stand=YYYY-MM-DD`, schreibende nie (TS-07). Vertrauliche Feststellungen
liefert der Dienst für Nicht-Beteiligte nur maskiert (`maskiert: true`, Nummer und Status) – in jeder
Antwort gleich (Feststellungen, Kontext, Kontrollen, Durchführung, Ereignis): keine Steuerwirkung,
keine §-153-Angaben, keine Schwere. Geschützt ist, was heute oder zum Stichtag vertraulich ist;
`vertraulich` nennt überall das Kennzeichen zum Stichtag, `vertraulichAktuell` (Feststellungen, Kontext)
das heutige. Kennzahlen (Portfolio, Lücken) zählen vertrauliche Feststellungen
nur, wo die Zahl aus Sichtbarem folgt (Status, Zahl der Maßnahmen); §-153 und Schwere zählen nur
lesbare (RT-01). Lesen dürfen sie zuständige BT, Hauptbearbeitung und Beteiligte mit `cli` – und die
Kanzleileitung (Admins/Partner) immer, auf jedem Lesepfad, ohne Beteiligung und ohne Bezug
(`kannVertraulichLesen`, `liestAlleVertraulichen`; Produktentscheidung vom 21.10.2026, tcms-s12).
Mandantenpfade bleiben an `cli` gebunden; Schreibrechte ändern sich dadurch nicht.

| Methode | Pfad                                                                                         | Recht                                                                                           |
| ------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| GET     | `feststellungen`, `feststellungen/{id}`                                                      | Kanzlei mit Bezug (`kannLesen`)                                                                 |
| POST    | `feststellungen` (201), `…/{id}/weiter` (`von`), `…/{id}/wuerdigung` (`bisher`)              | `kannBearbeiten`; „NEIN" nur `kannWuerdigen`                                                    |
| POST    | `…/{id}/erklaerungen`, `…/{id}/massnahmen`, `…/{id}/nachkontrolle`                           | `kannBearbeiten` (201)                                                                          |
| POST    | `…/{id}/p153` (`entscheidung`, `bisher`, `frist`), `…/{id}/vertraulich`                      | `kannWuerdigen`                                                                                 |
| POST    | `…/{id}/verwerfen/beantragen` · `bestaetigen` · `ablehnen`                                   | `kannBearbeiten`, Bestätigung zweite Person; bei Auswirkung ≠ „NEIN" zusätzlich `kannWuerdigen` |
| POST    | `massnahmen/{id}/erledigen`                                                                  | `kannBearbeiten` oder verantwortlich                                                            |
| GET     | `ereignisse`, `ereignisse/{id}`, `ereignisse/{id}/anlagen/{sha256}`                          | Kanzlei mit Bezug                                                                               |
| GET     | `ereignis-anlagen?dokumentId=` (Abgleich der kanzleikonsole, tcms-s11)                       | Kanzlei mit Bezug (Leserecht); fremde/unbekannte Dokument-ID: leer                              |
| POST    | `ereignisse` (201), `…/{id}/in-pruefung`, `…/{id}/folgen` (201)                              | `kannBearbeiten`                                                                                |
| POST    | `…/{id}/folgen/anlegen`, `…/folgen/{folgeId}/verwerfen`, `…/abschliessen`                    | `kannBearbeiten`                                                                                |
| POST    | `…/folgen/{folgeId}/erledigen`                                                               | `kannBearbeiten` oder zuständig                                                                 |
| POST    | `…/{id}/verwerfen/beantragen` · `bestaetigen` · `ablehnen`                                   | `kannBearbeiten`, Bestätigung zweite Person                                                     |
| GET     | `portal/ereignisse` (Portal)                                                                 | aktive Rolle beim eigenen Mandanten; GV/TCB alle Meldungen, sonst nur eigene (RT4-T-04)         |
| POST    | `portal/ereignisse` (Portal, 201, Anlagen nur als Verweise, `idempotenzSchluessel` optional) | GV oder TCB des eigenen Mandanten                                                               |
| GET     | `laender`                                                                                    | Kanzlei mit Bezug                                                                               |
| POST    | `laender` (201), `laender/staende` (201)                                                     | `kannBearbeiten`                                                                                |

`POST portal/ereignisse` nimmt optional `idempotenzSchluessel` (UUID, von der kanzleikonsole je Meldung
neu gesetzt): Mit demselben Schlüssel meldet dieselbe Person beim selben Mandanten innerhalb von 24 h
genau ein Ereignis – eine Wiederholung (auch gleichzeitig) liefert `201` mit derselben Antwort, ohne
neues Ereignis, Nachricht oder Audit; ein anderer Inhalt ergibt `409` mit `konflikt:
IDEMPOTENZ_ABWEICHUNG`. So lässt sich eine Meldung mit unklarem Ausgang gefahrlos wiederholen und die
Anlagen-Bindung abschließen. Nach 24 h gilt der Schlüssel als verbraucht. Je Person und Mandant gelten
höchstens 20 Meldungen in einer Stunde (echte Zeit; darüber `409` mit `konflikt: ZU_VIELE_MELDUNGEN`,
Wiederholungen zählen nicht). `benachrichtigen.name` ist ohne Wirkung (adressiert wird nur über die ID).

Ereignisnummern (`<Jahr>-T-<nnnn>`) laufen wie Feststellungsnummern je Programm (Mandant), nicht je
Kanzlei: Kontakte sehen sie im Portal, eine kanzleiweite Folge verriete das Meldeaufkommen anderer
Mandanten. Wiedervorlage-Nummern bleiben kanzleiweit.

`…/{id}/wuerdigung` nennt in `bisher` das Merkmal der gesehenen Angaben (SHA-256, `wuerdigungMerkmal` aus
dem Detail); hat sie inzwischen jemand geändert, antwortet der Dienst `409` und ändert nichts.
`…/{id}/p153` verlangt `frist` bei Berichtigung und weiterer Klärung und weist sie bei den anderen beiden
Entscheidungen ab (`400` mit Feld `frist`).

`…/verwerfen/bestaetigen` nimmt den gesehenen Antrag mit: bei Ereignissen `{ antragId }`
(`verwerfenAntrag.antragId` im Detail), bei Feststellungen `{ antragId, auswirkung }`
(`verwerfen.antragId` und die gesehene steuerliche Auswirkung). Wurde der Antrag zurückgezogen und neu
gestellt oder die Auswirkung geändert, antwortet der Dienst `409`. Solange das Verwerfen eines
Ereignisses beantragt ist, werden keine Folgen angelegt oder vorgeschlagen; Folgen mit verknüpftem Objekt
(Risiko, Durchführung, Feststellung) schließen Antrag und Bestätigung aus. Abschließen ohne zweite Person
verlangt eine erledigte Folge mit Objekt, sobald eine Folge verworfen ist (Hinweis-Folgen allein ersetzen
die zweite Person nicht). Eine Risikofolge zählt nur mit Neubewertung seit dem Anlegen (sie verweist dann
auf den neuen Risikostand); ohne sie hebt „erledigt“ nur die Markierung auf
(`tcms.risiko.markierung_aufgehoben`) und zählt wie eine verworfene. Das Detail nennt je erledigter
Risikofolge `neubewertet` (sonst `null`). Eine Markierung aus einer
Profiländerung ohne eigene Folge (`Risiko.neuBewertenProfilStandId`) hebt nur die Neubewertung auf. Eine Feststellung mit offenen Maßnahmen wird nicht verworfen, eine mit offenem
Antrag nicht geschlossen. Der maßgebliche Stand der Nachkontrolle steht einmal in `nachkontrolleLage`
(`@tcms/domain`) und gilt für Schließen, neue Nachkontrolle, Detail und den Betriebsstand der Kontrolle: Es
zählt ihr zuletzt abgeschlossener Nachtrag (ein entfallener nicht), ein offener Nachtrag lässt das Ergebnis offen; wurde nach ihrer Ausführung eine Maßnahme angelegt oder erledigt,
ist sie überholt und erlaubt das Schließen nicht mehr. Eine neue Nachkontrolle ist möglich bei Stand „mit
Befund“ oder „entfallen“ oder wenn sie überholt ist; das Detail nennt dazu `nachkontrolle.nachtrag`,
`ueberholt`, `ohneBefund` und `ersetzbar`. Fristen und Fälligkeiten liegen höchstens fünf Jahre nach heute, das Datum eines Ereignisses höchstens zwei Jahre
vor oder nach heute.

`GET ereignis-anlagen?dokumentId=` (tcms-s11) ist das Gegenstück zu `nachweise?dokumentId=` für Anlagen
von Ereignis-Meldungen: je Anlage einer Meldung dieses Mandanten mit der Dokument-ID `ereignisId`, `nummer`,
`status` des Ereignisses (auch `VERWORFEN`), `sha256` und `entfernt` (Anlagen stehen im unveränderlichen
Meldungs-Audit, derzeit immer `false`). Die kanzleikonsole gibt eine „ungeklärte Anlage“ nur bei leerer
Liste frei. Nur UUIDs (sonst `400`), Vergleich ohne Groß-/Kleinschreibung; Dokument-IDs anderer Mandanten
und unbekannte ergeben dieselbe leere Liste. Ereignisse sind nicht vertraulich (RT-01 gilt für
Feststellungen); die Antwort enthält nichts aus Feststellungen. Eigener Pfad, weil `ereignisse/anlagen`
mehrdeutig zu `ereignisse/{id}` wäre.

`POST …/{id}/weiter` antwortet `409` nur, wenn der Status inzwischen ein anderer als `von` ist
(gleichzeitige Änderung); ist der Schritt auf dem gesehenen Stand fachlich gesperrt (abgeschlossen, kein
weiterer Schritt, §-153-Würdigung offen, Maßnahme fehlt oder offen, Nachkontrolle fehlt oder überholt), `400 UNGUELTIG`
mit dem Grund in `felder.von`.

`GET ereignisse/{id}` trägt `rechte` für `abschliessen` und `verwerfen.beantragen`/`verwerfen.bestaetigen`,
je `{ erlaubt, verweigerung }`: `verweigerung` ist der Grund des `403`, den die Operation jetzt liefern
würde (dieselbe Vorbedingung `hindernisEreignis` wie die Operation), `null` bei Erlaubnis oder wenn nur der
Zustand entgegensteht (`409`); im historischen Stand nie erlaubt. `GET portal/ereignisse` liefert `melden`
(Melderecht wie `POST portal/ereignisse`: GV oder TCB) und `programmVorhanden`.

Umsätze im Länder-Monitor gelten für das Kalenderjahr ihres Datenstands. Summen und Lieferschwelle
beziehen sich auf das Kalenderjahr des Stichtags (`fernverkaeufeImJahr` in `@tcms/domain`, für Kontext,
Beschreibung und das Ereignis T-04): Ein Stand aus dem Vorjahr zählt mit seinem laufenden Wert als Vorjahr,
ein älterer gar nicht. Länder ohne Stand im Jahr des Stichtags tragen `nichtAktuell: true` (Kontext
`laender[]`, `GET laender` `historie[]`, Baustein `LAENDER`).

`GET laender` liefert je Land im Monitor `bezuege` (jüngster Stand bis zum Stichtag, deterministisch
aus seinen Merkmalen): aktive Risiken mit Länderbezug (Code und Grund: Fernverkäufe, Steuersätze, OSS,
Lager, ZM), Codes der aktiven Kontrollen an diesen Risiken und IDs der Ereignisse bis zum Stichtag, die
den Namen des Landes in Titel oder Beschreibung nennen (der Code allein nicht: „IT“, „HR“, „NL“ sind
gängige Abkürzungen). Feststellungen gehen in die Bezüge nicht ein; `feststellungen` ordnet sie über das
Land betroffener Erklärungen zu und enthält vertrauliche nur für die Kanzleileitung, für alle anderen
nie (RT-01, tcms-s12). Neue Erklärungen nennen das Land als Ländercode; ausgeschriebene Länder älterer
Einträge ordnet `landCode` (`@tcms/domain`) über die Landesnamen des Katalogs zu. `POST laender/staende` nennt je Land `gesehenerStandId` (jüngster Stand der
Historie); ist inzwischen ein anderer Stand der jüngste, antwortet der Dienst `409`.

**Endpunkte Programm, Beschreibung, Freigaben, Postausgang** (`…` = `/v1/mandanten/:mandantId`;
Rechte prüft `packages/service`, Eingaben und Antworten in
`packages/contract/src/bereiche/programm-beschreibung.ts`):

| Methode | Pfad                                                   | Recht (sonst `404` bzw. `403` mit Grund)                                                                 |
| ------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| GET     | `/v1/nachrichten/offen?limit=&nach=`                   | nur Systemakteur (tenantweit); Codes zuerst; verfallene Codes nicht ausgeliefert, geleert                |
| POST    | `/v1/nachrichten/:nachrichtId/zugestellt`              | nur Systemakteur; idempotent, leert Text und Code; fremde ID `404`; nie ausgeliefert und verworfen `409` |
| POST    | `/v1/nachrichten/:nachrichtId/unzustellbar`            | nur Systemakteur; `{ grund }`, idempotent je Grund, leert Text und Code                                  |
| GET     | `…/einrichtung?berufstraegerId=&bearbeitungId=&…`      | `kannLesen`                                                                                              |
| POST    | `…/einrichtung/entwurf`, `…/einrichtung/anlegen`       | `kannBearbeiten`; ein Programm je Mandant; `gesehen` (Stand des Entwurfs) sonst `409`                    |
| GET     | `…/beschreibung?stand=`                                | `kannLesen`                                                                                              |
| POST    | `…/beschreibung/versionen`, `…/versionen/:id/…`        | `kannBearbeiten`; nur eingerichtet; Review-Abschluss: nicht durch Bearbeitende, gesehener Text (SHA-256) |
| POST    | `…/ziele/freigabe`                                     | `kannBearbeiten`; nur eingerichtet; an aktive GV; höchstens eine offene Ziele-Freigabe (`409`)           |
| POST    | `…/freigaben/:freigabeId/neuadressierung`              | `kannBearbeiten` (TS-06, auditiert)                                                                      |
| GET     | `…/kommunikation/freigaben?stand=`                     | `kannLesen`                                                                                              |
| GET     | `…/portal/freigaben`                                   | Mandantenkontakt mit aktiver Rolle                                                                       |
| POST    | `…/portal/freigaben/:freigabeId/code` bzw. `freigeben` | adressierte gesetzliche Vertretung; Code höchstens 5-mal je Stunde; `409` mit `konflikt`                 |
| POST    | `…/portal/freigaben/:freigabeId/kenntnisnahme`         | adressierte Person                                                                                       |

Abschnitt speichern (`…/versionen/:id/abschnitte`) verlangt `bisher`: den SHA-256 des gesehenen
Abschnitts (`abschnittMerkmale` je Version aus dem Lesen bzw. `sha256` des letzten Speicherns). Hat
eine andere Person denselben Abschnitt inzwischen geändert, antwortet der Dienst `409`, statt deren
Text zu überschreiben; Änderungen an anderen Abschnitten stören nicht.

Die lebenden Bausteine der Beschreibung (`bausteine`, Portal `live`) sind streng (`BausteinSatzSchema`:
jedes Feld Pflicht, keine Zusatzfelder); neue Snapshots friert der Dienst nur in dieser Form ein.
Eingefrorene Inhalte liest der Vertrag tolerant (`BausteinSatzSnapshotSchema`), weil ihr SHA-256 sie
festschreibt. Baustein VERANTWORTUNG: `gegenzeichnung` ist nur der Name, `gegenzeichnungMandant` sagt,
ob beim Mandanten gegengezeichnet wird; ältere Snapshots ohne das Feld tragen „ (Mandant)" im Namen.

`GET …/einrichtung` liefert in beiden Zuständen (Assistent offen oder eingerichtet) `heute`: den
Kalendertag der Uhr des Dienstes (Europe/Berlin), mit dem auch die Prüfung beim Speichern rechnet.
Nennt die Query keine Berufsträger:in bzw. Hauptbearbeitung, bleiben die damit vorbelegten Personen
im Plan `null` (offen, Prüfpunkt in Schritt 5), nie eine leere Zeichenkette (tcms-s10).
`POST …/einrichtung/entwurf` mit `ziel: weiter` schließt nur den nächsten offenen Schritt oder einen
früheren ab, sonst `400` mit dem offenen Schritt in `felder`; nach einer Profil- oder Risikoänderung sind
die Folgeschritte neu zu bestätigen.

Bestätigungscodes erreichen die Empfänger nur über den Postausgang (Adresse = Personen-ID); keine
andere Antwort, kein Log und kein Audit enthält einen Code. Eine offene Nachricht ist nach `zweck`
diskriminiert (`OffeneNachrichtSchema`) und trägt `mandantId`, `empfaengerArt` (`KONTAKT` bzw. `KANZLEI`
bei `EREIGNIS_GEMELDET`) und Vorlagendaten `daten`; `betreff`/`text` bleiben Rückfall. Der Code steht nur
in der offenen Nachricht und wird bei Zustellung bzw. Verwerfen (Freigabe erledigt, Code abgelaufen,
ersetzt, gesperrt oder neu adressiert) geleert. Ein falscher Code ergibt `200` mit
`freigegeben: false` (der Fehlversuch bleibt gezählt und protokolliert).

Kann die kanzleikonsole eine Nachricht nicht zustellen, meldet ihr Systemakteur sie als unzustellbar
(`grund`: `EMPFAENGER_UNGUELTIG`, `KEIN_PORTALZUGANG`, `ABGELAUFEN`, `SONSTIGES`); die Nachricht ist
damit abgeschlossen wie bei der Zustellung (Audit `tcms.nachricht.unzustellbar` ohne Inhalte).
Jede dauerhaft gescheiterte Nachricht ist so zu melden, sonst liefert sie jeder Abruf erneut; an
offenen Nachrichten liest `nach` (ID der letzten Nachricht des vorigen Abrufs) vorbei.
Freigabenhistorie, CMS-Beschreibung (`freigaben`) und Risikoakzeptanzen tragen je Freigabe
`zustellung`: Status der jüngsten Nachricht an den aktuellen Empfänger (`OFFEN`, `ZUGESTELLT`,
`UNZUSTELLBAR` mit `grund`, `VERWORFEN`), mit Zweck und Zeitpunkten, ohne Inhalte; `null` ohne Nachricht
und im historischen Stand. Bei „unzustellbar" adressiert die Kanzlei neu.

Tests: `pnpm --filter @tcms/api test`. Die PostgreSQL-Tests laufen gegen eine Datenbank, die wie in
Produktion aufgebaut ist (Bootstrap und Migration wie oben unter „Datenbank“), ausschließlich als
Laufzeitrolle `tcms_app`:

```bash
DB_TESTS=1 \
  DATABASE_URL=postgresql://tcms_app:tcms_app@localhost:5433/<db> \
  DATABASE_OWNER_URL=postgresql://tcms_owner:tcms_owner@localhost:5433/<db> \
  pnpm --filter @tcms/api test
```

`DATABASE_OWNER_URL` und `DATABASE_SUPERUSER_URL` (beide optional) prüfen zusätzlich, dass der Dienst
mit diesen Rollen nicht startet.

## Betrieb: Images, Migration, CI (Stufe 2)

Die kanzleikonsole betreibt das Tax-CMS mit zwei Images aus diesem Repository (Schnittstelle in
ADR 0001 §8). Basisimages sind per Digest gepinnt; Docker-Daemon und Registry braucht nur der Build.

```bash
docker build --target api --build-arg TCMS_VERSION=1.2.3 -t <praefix>/tcms-api:1.2.3 .
docker build --target migrate -t <praefix>/tcms-migrate:1.2.3 .
```

| Image          | Inhalt und Verhalten                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tcms-api`     | Node 24 Alpine, `dist/server.mjs`, Produktionsabhängigkeiten, erzeugter Prisma-Client; kein pnpm/npm/tsx/esbuild, keine Prisma-CLI, keine Seeds/Demo/Tests. UID/GID 10001, Port 3200, Healthcheck `node /app/healthcheck.mjs`. Umgebung wie unter „Dienst (headless)". |
| `tcms-migrate` | PostgreSQL 18 Alpine (psql), ohne Node. Ohne Argumente: Bootstrap der Rollen, Migrationen mit Ledger `_prisma_migrations` (SHA-256), Prüfung von Rollen und RLS. UID 70.                                                                                               |

Die Werte des Dienstes (Präfix `TCMS` der Umgebung, Rollen, Sperre der Migrationen, Policy, Tabellen
ohne Tenant oder nur zum Anhängen) liest der Läufer aus `packages/db/dienst.conf` (im Image
`/opt/tcms/dienst.conf`; nur `NAME=WERT`, nie als Shell ausgeführt, jeder Wert gegen ein festes Muster).
Läufer, Bootstrap, Prüfung und `rollen.psql` sind so für tcms und fibu dieselben Dateien.
`tcms-migrate` (`packages/db/betrieb/migrate.sh`) braucht `TCMS_DB_SUPERUSER_URL`, `TCMS_DB_OWNER_URL`
(Rolle `tcms_owner`, Passwort darf fehlen), `TCMS_DB_OWNER_PASSWORD` und `TCMS_DB_APP_PASSWORD`. Er ist
idempotent und bricht ab, wenn eine angewandte Migration eine andere Prüfsumme hat, eine Migration
unvollständig ist, die Datenbank Migrationen kennt, die das Image nicht kennt, oder die Prüfung scheitert
(Exit 64 Konfiguration, 65 unzulässige Migration oder `dienst.conf`, 69 psql fehlt oder ist älter als 15, 2 Bootstrap,
3 Migration, 4 Prüfung). Jede `migration.sql` liest er genau einmal und prüft, hasht und führt dieselben
Bytes aus; vor jeder Verbindung weist er Backslashes (psql-Metabefehle), NUL, `CONCURRENTLY`, offene
Literale oder Kommentare am Dateiende und jede Transaktionssteuerung auf oberster Ebene ab (`BEGIN`,
`START`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE TRANSACTION`, auch
hinter einem `;` derselben Zeile; Literale, Kommentare und plpgsql-Rümpfe zählen nicht). Außerhalb der
Migrationstransaktionen ist seine Sitzung schreibgeschützt: Verließe eine Migration ihre Transaktion
doch, scheiterte jede weitere Änderung, und es entstünde kein Ledger-Eintrag (Exit 3).
Passwörter gehen nur über die Umgebung an psql, nie in eine Kommandozeile oder die Ausgabe; psql erbt
sonst nur `PATH` und die Locale. TLS: `?sslmode=…` in beiden URLs (kein anderer Parameter); für
`verify-ca`/`verify-full` nennt `TCMS_DB_SSLROOTCERT` die CA-Datei (absoluter Pfad, lesbar) oder
`system` (CA-Speicher des Systems, nur mit `verify-full`), sonst bricht er vor jeder Verbindung ab.
Lokal braucht er psql ≥ 15 (`\getenv`; ein älteres psql weist er vor jeder Verbindung ab):

```bash
TCMS_DB_SUPERUSER_URL=postgresql://postgres@localhost:5433/tcms \
  TCMS_DB_OWNER_URL=postgresql://tcms_owner@localhost:5433/tcms \
  TCMS_DB_OWNER_PASSWORD=… TCMS_DB_APP_PASSWORD=… bash packages/db/betrieb/migrate.sh
```

### Sicherung und Rücksicherung

RLS gilt auch für `tcms_owner` (`FORCE`). Gesichert wird deshalb mit einer Rolle, die RLS umgeht: dem
Superuser oder einer eigenen Rolle nur für Sicherungen (`LOGIN BYPASSRLS`, Mitglied von
`pg_read_all_data`, `CONNECT` auf die Datenbank; nie `tcms_app` oder `tcms_owner` so erweitern).

```bash
pg_dump -U <sicherungsrolle> -Fc -f tcms.dump tcms
pg_restore --data-only --table=AuditEvent -f - tcms.dump | grep -c '^[0-9]'   # > 0, sonst leer
```

> **Nie `pg_dump --enable-row-security`.** Als `tcms_owner` bricht `pg_dump` ab. Mit diesem Schalter
> endet es mit Exit 0, die Sicherung enthält aber keine einzige Zeile der Mandanten. Auch der Hinweis
> in der Fehlermeldung (`NO FORCE ROW LEVEL SECURITY`) ist kein Ausweg: Er schaltet die
> Mandantentrennung für `tcms_owner` ab.

Rücksicherung immer vollständig in eine leere Datenbank, bei angehaltenem Dienst. Nur die Daten in
eine migrierte Datenbank zu laden scheitert (Trigger der CMS-Beschreibung, Fremdschlüssel). In einem
neuen Cluster fehlen die beiden Rollen, ohne sie bricht `pg_restore` ab:

```bash
psql -U postgres -c 'CREATE ROLE tcms_owner' -c 'CREATE ROLE tcms_app'   # nur im neuen Cluster
psql -U postgres -c 'CREATE DATABASE tcms TEMPLATE template0'
pg_restore -U postgres -d tcms --exit-on-error --single-transaction tcms.dump
```

Danach `tcms-migrate` ausführen: Es richtet Attribute und Passwörter der Rollen und die
Datenbankrechte ein (beides steht nicht im Dump), spielt neuere Migrationen nach und prüft RLS und
Rechte. Zuletzt den Dienst starten und je Kanzlei die Audit-Kette prüfen (`POST /v1/audit/pruefen`).
Die Sicherung enthält offene Nachrichten mit Bestätigungscodes im Klartext und ist so zu schützen wie
die Datenbank. Nicht enthalten sind `TCMS_CODE_SCHLUESSEL` (ohne ihn gelten offene Codes als
abgelaufen) und die Dokumente, die bei der kanzleikonsole liegen.

### Prüfung ohne Docker, CI

Ohne Docker prüfbar: `pnpm image:pruefen` (Regeln für Dockerfile und `.dockerignore`: je Basisimage
genau eine globale, per Digest gepinnte `ARG`, keine Parser-Direktive, kein `ADD`/Heredoc,
`--from=` nur aus einem früheren Stage, in den ausgelieferten Stages genau ein `USER`/`CMD`
bzw. `ENTRYPOINT`, keine `RUN`-Optionen und – heuristisch über den Anweisungstext – keine Werkzeuge
oder Downloads) und
`DATABASE_URL=<tcms_app> scripts/simuliere-image.sh <verzeichnis>` (Build-Schritte auf dem
Build-Kontext, Start des Bundles mit `node`, Health, signierte Anfrage, `SIGTERM`). Ohne eigene
Datenbank nimmt das Skript stattdessen den Superuser eines eigenen Test-Clusters und baut sich eine
Datenbank selbst auf (`scripts/sim-datenbank.sh`):

```bash
TCMS_SIM_PGHOST=127.0.0.1 TCMS_SIM_PGPORT=55433 TCMS_SIM_PGUSER=postgres \
  TCMS_SIM_PASSWOERTER_DANACH=entwicklung scripts/simuliere-image.sh /tmp/tcms-sim
```

Es legt `tcms_sim_<zufall>` an, baut sie mit `tcms-migrate` auf (starke Einmalpasswörter für
`tcms_owner`/`tcms_app`, nur in der Prozessumgebung, nie in Kommandozeile, Datei oder Ausgabe),
startet den Dienst dagegen und löscht die Datenbank am Ende, auch nach einem Fehler; fremde
Datenbanken bleiben unberührt. `TCMS_SIM_PGPASSWORD` (optional) ist das Superuser-Passwort,
`TCMS_SIM_PGDATABASE` die Wartungsdatenbank (Standard `postgres`). Die Rollen sind clusterweit: nur
auf einem eigenen Test-Cluster, nie gleichzeitig mit anderen Läufen, die Rollenpasswörter setzen
(z. B. unter `flock`); `TCMS_SIM_PASSWOERTER_DANACH=entwicklung` setzt danach die
Entwicklungspasswörter wieder, sonst kennt niemand mehr die Passwörter der Rollen. `DATABASE_URL` und
`TCMS_SIM_PG*` schließen sich aus. Die Tests des Läufers und der eigenen Simulationsdatenbank setzen
ebenfalls clusterweite Rollenpasswörter und laufen daher nur auf Anforderung gegen eine Testinstanz:
`TCMS_MIGRATE_TESTS=1 TCMS_MIGRATE_TEST_SUPERUSER_URL=<superuser>/postgres pnpm --filter @tcms/db exec
vitest run src/__tests__/migrate.db.test.ts` bzw. `TCMS_SIM_TESTS=1 TCMS_SIM_PGHOST=… TCMS_SIM_PGPORT=…
TCMS_SIM_PGUSER=… pnpm --filter @tcms/api exec vitest run src/__tests__/simulation.test.ts`.

CI (`.forgejo/workflows/ci.yml`): Lieferketten-Prüfung (`scripts/pruefe-lieferkette.sh`: pnpm-Regeln,
jede Abhängigkeit in jedem `package.json` und jeder Eintrag unter `overrides` mit exakter Version
`X.Y.Z` bzw. `workspace:*`) vor jeder Installation, frozen Lockfile, Format, Typecheck, Tests ohne und mit PostgreSQL 18 (Datenbank aus
`tcms-migrate`, zweimal; der Service lauscht nur auf localhost), Laufzeit-Simulation, Sicherheit (`.forgejo/workflows/security.yml`: gitleaks,
`pnpm audit --prod` blockierend ab „high“, ganzer Graph nicht blockierend; zusätzlich täglich um 03:47 UTC
und von Hand), Build beider Images; auf
Tags `v*` (gleich der Version von `apps/api`) Trivy-Gate, SBOM und Push nach
`${REGISTRY}/taxtronik/tcms-api` bzw. `…/tcms-migrate` mit Digests in der Zusammenfassung. Forgejo:
Variable `REGISTRY`, Secrets `REGISTRY_USER` und `REGISTRY_TOKEN`.

`pnpm vertrag:export` gibt bei sauberem Baum Commit und SHA-256 je Datei von `packages/contract/src`
(ohne Tests) im Format von `packages/tcms-contract/VENDOR.json` der kanzleikonsole aus;
`pnpm vertrag:export --paket domain` dasselbe für `packages/domain/src` ohne Tests und ohne
`audit.ts` (`packages/tcms-domain/VENDOR.json`, Oberflächen der kanzleikonsole ab Stufe 3). Alle
Dateien eines vendorten Pakets müssen normale Dateien sein (Modus 100644). Das gilt im ganzen
Repository außer für die drei direkt gestarteten Shell-Skripte (`repo-dateimodus.test.ts`, AGENTS.md).

Die Ergebnisse der technischen und fachlichen Prüfung vom 20. November 2026 stehen im
[Prüfbericht](docs/Pruefbericht-2026-11-20.md).

## Grenzen dieses Stands

- **Anmeldung:** Die Demo-Oberfläche kennt nur die Personenauswahl (nie in Produktion). Im
  Zielbild meldet die kanzleikonsole an und ruft das Tax-CMS mit Dienst-Token und signierter
  Akteursbestätigung auf (ADR 0001 §3).
- **E-Mail:** kein Versand; Nachrichten und Bestätigungscodes stehen im Postausgang (Demo:
  Entwicklungs-Postausgang; Dienst: Abholung durch den Systemakteur der kanzleikonsole über
  `/v1/nachrichten`, Zustellung mit deren Vorlagen).
- **Nachweisablage:** Demo: Dateisystem unter `.data/nachweise`, Pfad nur in der Form
  `<2 Hex>/<SHA-256>`, beim Lesen gegen den SHA-256 geprüft. Kein WORM-Speicher, kein Virenscan.
  Der Dienst speichert nur Verweise; Dateien nimmt die kanzleikonsole an (ADR 0001 §6). Die Demo
  spielt dabei die kanzleikonsole (Ablage, Dokument-ID als UUID) und reicht nur den Verweis weiter.
- **Audit:** SHA-256-Hashkette je Tenant (Kettenversion 2), ohne qualifizierten Zeitstempel.
- **Demo-Lader:** lesen über die Service-Lader bzw. `db` aus `apps/web/src/server/demo.ts` (je
  Aufruf eine Transaktion im Demo-Tenant, nur lesende Methoden). Actions sind dünne Hüllen um die
  Operationen aus `packages/service` (Prüfung und Änderung in derselben Transaktion, TS-05); die
  Demo selbst schreibt nicht.
- **Katalog:** Risiken, Kontrollen, Normanker und Matrix-Startwerte sind ungeprüfte Entwürfe und vom
  Berufsträger zu kalibrieren.
- **Prio-B-Bereiche schlank:** Kontrollkalender, Kommunikation, Prüfungsvorbereitung und Katalog nur
  lesend; Kontrolle bearbeiten (S7), Nachweispaket-Export sowie PDF/DOCX-Export der Beschreibung fehlen.
- **Risiken deaktivieren:** Weder Dienst noch Demo können ein aufgenommenes Risiko deaktivieren oder
  reaktivieren. Schlägt das Profil es nicht mehr vor, bleibt es aktiv (Hinweis im Geschäftsprofil).
- **Freigaben in der Demo:** Eine offene Freigabe neu adressieren und den Zustellstatus ihrer
  Nachricht (`zustellung`) bietet nur der Dienst für die kanzleikonsole; die Demo zeigt beides nicht.

Eine Lizenz ist noch nicht festgelegt.

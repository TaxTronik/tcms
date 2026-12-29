# ADR 0001 – Tax-CMS als headless Dienst der kanzleikonsole

- **Status:** angenommen (2026-10-19, Rey Koxha)
- **Kontext-Repos:** `tcms` (dieses Repo), `kanzleikonsole` (TaxTronik)

## 1. Entscheidung

Das Tax-CMS wird wie Signal ein interner Dienst ohne eigene Oberfläche. Die
kanzleikonsole besitzt Anmeldung, Kanzleien (Tenants), Mandanten, Mitarbeiter
und Mandantenkontakte und rendert alle Screens. Sie ruft das Tax-CMS über eine
interne URL auf. Das Tax-CMS hält die fachlichen Daten des Tax-CMS (Programme,
Risiken, Kontrollen, Durchführungen, Feststellungen, Ereignisse, Beschreibungen,
Freigaben, Audit) in einer eigenen Datenbank.

Vom Produktverantwortlichen entschieden:

| Frage               | Entscheidung                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Aufrufer und Person | Dienst-Token **und** je Anfrage eine Ed25519-signierte Akteursbestätigung der kanzleikonsole (Abschnitt 3)                                 |
| Mandantentrennung   | `tenant_id` in jeder Tabelle, PostgreSQL-RLS, Laufzeitrolle ohne BYPASSRLS (Abschnitt 4)                                                   |
| Nachweis-Dateien    | Dokumentenpipeline der kanzleikonsole (Virenscan, Journal, WORM); das Tax-CMS speichert nur Verweis, Name, Größe und SHA-256 (Abschnitt 6) |
| Tax-CMS-Rollen      | im Tax-CMS, an IDs der kanzleikonsole; Login, Personen und Zuständigkeit der Kanzlei kommen aus der kanzleikonsole (Abschnitt 5)           |

## 2. Bausteine

| Paket               | Rolle                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/domain`   | reine Fachlogik (unverändert in der Rolle)                                                                                                   |
| `packages/contract` | **neu**: zod-Schemas des HTTP-Vertrags (Anfragen, Antworten, Fehlercodes) und der Akteursbestätigung; wird von der kanzleikonsole importiert |
| `packages/db`       | Prisma-Schema, Mandantenkontext (`mitTenant`), Audit je Tenant                                                                               |
| `packages/service`  | **neu**: Fachoperationen und Lader als Funktionen `(ctx, eingabe)`; `ctx` enthält Transaktion, Akteur, Uhr, Ablage-Port                      |
| `apps/api`          | **neu**: HTTP-Dienst (Hono auf Node 24), nur interne Erreichbarkeit                                                                          |
| `apps/web`          | Demo-Oberfläche bis zur Portierung in die kanzleikonsole; nutzt `packages/service` mit Demo-Akteuren; wird nie produktiv ausgeliefert        |

Kein Code in `apps/api` oder `apps/web` enthält Fachregeln; beide rufen
`packages/service`.

## 3. Authentifizierung zwischen den Diensten

Jede Anfrage an `/v1/*` (außer `GET /v1/health`) trägt zwei Nachweise. Fehlt
einer oder ist er ungültig: `401` mit `{ ok: false, fehler: { code: 'NICHT_AUTHENTIFIZIERT' } }`,
ohne Detail, welcher Teil scheiterte (Detail nur im Server-Log). Beide gehören einem benannten
Aufrufer, und jeder Schlüssel bestätigt nur seine Akteursarten (3.5).

### 3.1 Dienst-Token

`Authorization: Bearer <token>`. Konfiguration `TCMS_SERVICE_TOKENS`: eine
kommagetrennte Liste `<aufrufer>:<token>` (3.5; mindestens ein Eintrag, jedes
Token ≥ 32 Zeichen), damit eine Rotation mit Überlappung möglich ist. Vergleich in konstanter Zeit gegen jeden
Eintrag (SHA-256 beider Seiten, dann `timingSafeEqual`).

### 3.2 Akteursbestätigung

Header `X-TCMS-Akteur`: kompakte JWS (`base64url(header).base64url(payload).base64url(signatur)`),
Ed25519, ausschließlich mit `node:crypto` erzeugt und geprüft.

Header: `{ "alg": "EdDSA", "typ": "tcms-akteur+jwt", "kid": "<schlüssel-id>" }`.
Andere `alg`/`typ` werden abgewiesen. `TCMS_ACTOR_PUBLIC_KEYS`: Liste
`<aufrufer>:<kid>:<Akteursarten>=<base64 SPKI-DER>` (3.5; kommagetrennt, mehrere
Schlüssel für die Rotation).

Payload (alle Felder Pflicht, wo nicht anders genannt; unbekannte Felder → abweisen):

| Feld  | Typ                                                                                        | Bedeutung                                                                                                                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iss` | `"kanzleikonsole"`                                                                         |                                                                                                                                                                                                                                                                                                                                          |
| `aud` | `"tcms"`                                                                                   |                                                                                                                                                                                                                                                                                                                                          |
| `iat` | Sekunden                                                                                   | nicht mehr als 30 s in der Zukunft                                                                                                                                                                                                                                                                                                       |
| `exp` | Sekunden                                                                                   | `exp > now`, `exp - iat ≤ 120`                                                                                                                                                                                                                                                                                                           |
| `jti` | 22–64 Zeichen base64url                                                                    | Einmal-ID; das Tax-CMS speichert sie bis `exp` + 300 s Karenz (`JTI_KARENZ_S`) und weist Wiederholungen ab: `401 NICHT_AUTHENTIFIZIERT` wie jeder Authentifizierungsfehler, der Grund `JTI_WIEDERHOLT` steht nur im Log                                                                                                                  |
| `tnt` | UUID, nicht die Nil-UUID                                                                   | Tenant (Kanzlei) der kanzleikonsole                                                                                                                                                                                                                                                                                                      |
| `sub` | UUID                                                                                       | Person: Mitarbeiter-ID bzw. Mandantenkontakt-ID der kanzleikonsole; Systemakteur: feste ID des Dienstnutzers je Tenant                                                                                                                                                                                                                   |
| `knd` | `"KANZLEI"` \| `"MANDANT"` \| `"SYSTEM"`                                                   | Akteursart (3.4)                                                                                                                                                                                                                                                                                                                         |
| `nam` | String 1–200 (getrimmt, Code Points), Zeichenregel wie jeder einzeilige Name (`einzeilig`) | Anzeigename zum Zeitpunkt der Anfrage (für Audit und Nachrichten); beim Systemakteur seine Bezeichnung. Ohne Zeilenumbruch, Steuer-, Richtungs- und unsichtbare Zeichen und einzelne Surrogate (`actorName` liegt im Hash der Audit-Kette); `signiereAkteur` und `pruefeAkteur` weisen gleich ab (`CLAIMS`, nach außen `401` ohne Grund) |
| `rol` | `{ adm: boolean, bt: boolean }`                                                            | nur `KANZLEI` (dort Pflicht): Admin/Partner der Kanzlei; Berufsträger:in                                                                                                                                                                                                                                                                 |
| `cli` | `{ id: UUID, bt: boolean, hb: boolean }`                                                   | optional bei `KANZLEI`, Pflicht bei `MANDANT`, verboten bei `SYSTEM`: Mandant, auf den sich die Anfrage bezieht. Die kanzleikonsole setzt `cli` nur, wenn die Person Zugriff auf den Mandanten hat. `bt`: zuständige:r Berufsträger:in, `hb`: Hauptbearbeitung (bei `MANDANT` beide `false`)                                             |
| `req` | `{ m: Methode, p: Pfad+Query, b: base64url(SHA-256(Body)) }`                               | bindet die Bestätigung an genau diese Anfrage; leerer Body → Hash des leeren Strings                                                                                                                                                                                                                                                     |

Prüfreihenfolge im Dienst je Anfrage: Request-ID → Methode und Pfad bekannt
(rohes Target, sonst `404`/`405`) → `Content-Length` vorab gegen die
Body-Grenze (`413`, ohne zu lesen) → Dienst-Token (vor dem ersten Body-Byte:
ohne gültiges Token puffert der Dienst nichts, die Verbindung wird
geschlossen; Endpunkte ohne Bestätigung nur für zugelassene Aufrufer, 3.5) → Body roh lesen mit gestreamter Grenze (`413`) →
Akteursbestätigung: Größe (≤ 4 KiB) → Struktur → `kid` bekannt → Signatur →
Claims (zod, strikt) → Zeitfenster → `req` gegen die tatsächliche Anfrage
(Hash des rohen Bodys) → Aufrufer und Akteursart des Schlüssels (3.5) → `jti`
einmalig → Akteursart der Route und
Mandantenbindung (3.3, 3.4). Erst danach wird der Body geparst.
Mandantenübergreifende Listen warten zuletzt, nach allen Prüfungen und vor ihrer
Transaktion, am Tor (Abschnitt 4).

### 3.3 Mandantenbindung

- Jeder Pfad unter `/v1/mandanten/{mandantId}/…` verlangt `cli.id == mandantId`.
  Abweichung → `404` (nicht `403`, damit keine Existenz verraten wird).
- Jeder Endpunkt nennt im Endpunktregister die zugelassenen Akteursarten
  (`akteure`, Abschnitt 7). Jede andere Art erhält `404` wie ein unbekannter
  Pfad – vor jeder Auswertung der Eingaben.
- `MANDANT`-Personen erreichen nur Pfade ihres eigenen Mandanten und nur die
  Portal-Endpunkte (und `/v1/ich`); die Portal-Endpunkte erreichen nur sie
  (Stufe 5).
- Mandantenübergreifende Lesepfade (Portfolio, Arbeitskorb) bekommen die Liste
  der zugänglichen Mandanten-IDs im Body (gebunden über `req.b`, höchstens
  5 000 IDs) und liefern nur diese. Zusammen mit `bt` und `hb` (unten) trägt
  ein Body höchstens 6 700 Einträge, damit jede schemagültige Liste in die
  Body-Grenze von 256 KiB passt; größere Zuständigkeitslisten teilt die
  kanzleikonsole auf mehrere Anfragen auf (Zeilen und Einträge gelten je
  Mandant).
  - Rechenzeit: Alle Mandanten einer Anfrage liest der Dienst in einer
    Transaktion (Limit 30 s). Bis Dezember 2026 scheiterten schon 3 000. Der
    schlanke Lader (`kern/kontext-ueberblick.ts`) braucht für 500 Mandanten 1,4 s
    (Portfolio) und 1,1 s (Arbeitskorb) im besten, 2,1 s und 1,5 s im mittleren
    Lauf statt vorher 10,1 s und 10,1 s bzw. 12,4 s und 11,3 s.
  - Gemessen auf dem Entwicklungsrechner unter Fremdlast, jeder Mandant mit
    Programm und rund 120 Durchführungen: 2 500 Mandanten bei voll ausgelastetem
    Rechner 13,2 bis 18,7 s (Portfolio) und 8,6 bis 13,3 s (Arbeitskorb), also
    auch dann mit Reserve; 5 000 bei 43 bis 85 % Fremdlast 17,1 bis 29,1 s und
    11,1 bis 17,6 s, also innerhalb des Limits, aber ohne Reserve: Dauert es länger, antwortet
    der Dienst mit `503 ZEITLIMIT`. Die Grenze bleibt trotzdem bei 5 000, denn die
    kanzleikonsole verweigert darüber die ganze Liste. Der JavaScript-Thread steht dabei nie länger als rund
    0,1 s am Stück.
  - Es zählen die Programme, nicht die IDs: 5 000 IDs mit 1 000 Programmen
    brauchten bei voller Fremdlast 8,3 s und 5,1 s. Nachmessen:
    `portfolio.perf.test.ts` (`PERF_TESTS=1`, 2 500 Mandanten).
- Dieselben Lesepfade tragen je Mandant die Zuständigkeit wie `cli`:
  `bt` (Mandanten, für die die Person zuständige:r Berufsträger:in ist) und
  `hb` (Hauptbearbeitung) als Teilmengen von `mandantIds` im selben Body,
  ebenfalls über `req.b` gebunden. Doppelte oder nicht in `mandantIds`
  enthaltene Einträge → `400`. Die Angaben steuern nur Auswahl und
  Zuständigkeitskennzeichen der Liste; Schreibrechte entstehen daraus nie
  (Schreiben nur mandantenbezogen mit `cli`).

### 3.4 Akteursarten und Systemakteur (Stufe 4)

| Art       | Wer                                                                                                 | Rechte                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `KANZLEI` | Mitarbeiter:in der Kanzlei (`rol`, optional `cli`)                                                  | Abschnitt 5; Mandantenpfade nur mit `cli`                                                                                     |
| `MANDANT` | Mandantenkontakt (`cli` Pflicht, ohne Rollen)                                                       | nur Portal-Endpunkte des eigenen Mandanten, Rollen aus `MandantKontaktRolle`                                                  |
| `SYSTEM`  | Dienstnutzer der kanzleikonsole je Tenant, z. B. der Worker, der Nachrichten zustellt (kein Mensch) | **nur** `GET /v1/nachrichten/offen`, `POST /v1/nachrichten/:id/zugestellt` bzw. `…/unzustellbar`; jeder andere Endpunkt `404` |

Der Systemakteur hat weder `rol` noch `cli` (sonst `401`), `sub` ist eine von
der kanzleikonsole je Tenant fest vergebene UUID, `nam` seine Bezeichnung
(1–200 Zeichen). Eine erfundene Admin-Person wäre eine viel breitere Identität
(Abschnitt 5: Admin liest den ganzen Tenant). Der Ausschluss gilt in drei
Schichten, jede für sich getestet über alle Einträge des Endpunktregisters:

1. Routentabelle: Akteursart nicht in `akteure` → `404`, ohne Handler und ohne
   Tenant-Transaktion.
2. Kontexte: Operationen für Personen bekommen nur einen `DienstKontext`
   (`personAkteur`: Systemakteur → `404`, bevor die Transaktion benutzt
   wird); die Systemoperationen (abholen, Zustellung bzw. Unzustellbarkeit
   melden) nur einen `SystemKontext`
   (`systemAkteur`: jede Person → `404`, auch Admins).
3. Operationen und Rechte: Die Nachrichten-Operationen prüfen die Art vor
   ihrer Eingabe erneut; jede Rechtefunktion (Abschnitt 5) verweigert dem
   Systemakteur jedes Recht.

Im Audit ist ein Systemakteur erkennbar: `actorName` beginnt mit `System: `,
`detail.systemakteur` ist `true` (diesen Schlüssel setzt nur `mitAudit`);
beides liegt im Hash der Kette. Logs nennen `akteurArt`.

### 3.5 Aufrufer: Token, Schlüssel und Akteursarten gehören zusammen

Ergänzt am 29. Dezember 2026; Form und Fehlercode sind eine Festlegung der
Umsetzung und vom Produktverantwortlichen noch zu bestätigen. Anlass: Die
kanzleikonsole läuft künftig als zwei Prozesse, Kanzlei und Portal. Das Portal ist
aus dem Internet erreichbar. Wer es übernimmt, hat dessen Dienst-Token und
privaten Schlüssel, darf damit aber keine Kanzleiperson und keinen Systemakteur
bestätigen können.

Ein **Aufrufer** ist ein benannter Prozess der kanzleikonsole (`[a-z][a-z0-9-]*`,
höchstens 32 Zeichen, z. B. `kanzlei` und `portal`). Der Betreiber ordnet ihm
Tokens, Schlüssel und Akteursarten zu:

```
TCMS_SERVICE_TOKENS=kanzlei:<token>,portal:<token>
TCMS_ACTOR_PUBLIC_KEYS=kanzlei:<kid>:KANZLEI+SYSTEM=<SPKI>,portal:<kid>:MANDANT=<SPKI>
```

Geprüft beim Start; jeder Verstoß verhindert ihn, und es gibt keine Vorgabe:

- Jeder Eintrag nennt seinen Aufrufer, jeder Schlüssel mindestens eine bekannte
  Akteursart. Ein Eintrag in der früheren Form (`kid=…`, Token ohne Aufrufer) gilt
  nicht als „alles erlaubt“, sondern als Fehler.
- `MANDANT` steht nur allein. Ein Schlüssel, der Mandantenkontakte bestätigt,
  bestätigt nie eine andere Art, auch nicht durch einen Fehler des Betreibers.
- Alle Schlüssel eines Aufrufers tragen dieselben Arten (Rotation ändert nichts).
- Jeder Aufrufer hat mindestens ein Token und einen Schlüssel; Tokens, kid und
  Schlüssel sind über alle Aufrufer eindeutig.

Geprüft je Anfrage, nach Signatur, Claims, Zeitfenster und `req`, vor der `jti` und
damit vor jeder Wirkung: Der Schlüssel gehört demselben Aufrufer wie das
Dienst-Token, und `knd` ist eine seiner Arten. Das Token des Portals taugt also
nicht zusammen mit einem anderen Schlüssel und umgekehrt. Endpunkte ohne
Akteursbestätigung (`/v1/health`) stehen nur Aufrufern offen, deren Schlüssel
`KANZLEI` oder `SYSTEM` bestätigen darf (`ARTEN_OHNE_BESTAETIGUNG`); das prüft der
Dienst gleich nach dem Token, vor dem ersten Body-Byte.

Antwort: `403` mit `{ code: 'ZUGANG_NICHT_ZUGELASSEN' }`, ohne `grund`. Ein eigener
Code, weil hier weder ein Recht der Person fehlt (`NICHT_BERECHTIGT`) noch ein
Nachweis ungültig ist (`401`): Es ist ein Einrichtungsfehler oder Missbrauch. Er
verrät nichts, denn er setzt ein gültiges Token und, außer bei `/v1/health`, eine
gültige Signatur voraus. Im Log steht die Anfrage als Warnung mit `aufrufer`,
`kid`, `akteurArt`, `akteurId`, `tenantId` und dem Grund `SCHLUESSEL_AUFRUFER`,
`SCHLUESSEL_AKTEURSART` oder `NICHT_FUER_AUFRUFER`. Das Startprotokoll nennt die
Aufrufer mit ihren Arten.

Grenze: Ein übernommenes Portal kann weiterhin Mandantenkontakte jedes Tenants und
Mandanten bestätigen, denn der Dienst kennt deren Anmeldung nicht. Er lässt für sie
nur Portal-Endpunkte zu (3.3); was ein Kontakt dort darf, richtet sich nach seiner
Rolle (`MandantKontaktRolle`, 3.4).

## 4. Mandantentrennung in der Datenbank

- Jede Tabelle erhält `tenant_id uuid NOT NULL`; Indizes und eindeutige
  Schlüssel beginnen mit `tenant_id` (z. B. Wiedervorlagen je Kanzlei,
  Ereignis- und Feststellungsnummern je Programm `(tenant_id, programmId,
nummer)`). Ereignisnummern laufen je Programm, nicht je Kanzlei:
  Mandantenkontakte sehen sie im Portal, und die Lücken einer kanzleiweiten
  Folge verrieten das Meldeaufkommen anderer Mandanten (wie `seq`, RT-03).
  Nummernkreise sperren sich über einen Advisory-Lock je Tenant und
  Nummernkreis (Ereignisse und Feststellungen je Programm), genommen erst nach
  den Zeilen, unter denen angelegt wird (Programm → … → Nummernkreis, TS-05).
- Rollen: `tcms_owner` (Eigentümer der Tabellen, nur Migrationen),
  `tcms_app` (Laufzeit, `NOBYPASSRLS`, kein Superuser, nur DML).
  `ALTER TABLE … ENABLE/FORCE ROW LEVEL SECURITY` auf allen Tabellen; Policy
  `tenant_id = (SELECT tcms_aktueller_tenant())` für alle Befehle; die Funktion
  liest `current_setting('tcms.tenant_id', true)::uuid`. Die Unterabfrage lässt
  PostgreSQL den Tenant einmal je Abfrage statt je gelesener Zeile ermitteln.
- `mitTenant(tenantId, fn)` öffnet eine Transaktion und setzt
  `set_config('tcms.tenant_id', tenantId, true)`. Ohne gesetzten Tenant sieht
  die App-Rolle nichts. Jede API-Anfrage läuft vollständig in genau einer
  solchen Transaktion (Lesen wie Schreiben). Vor dem Commit prüft `mitTenant`,
  dass der Kontext unverändert ist; sonst Rollback (Abschnitt 10.1).
- Zeitlimits je Transaktion: Prisma begrenzt die Transaktion (30 s, Warten auf
  eine Verbindung 10 s), bricht aber eine Anweisung, die in der Datenbank wartet,
  nicht ab – sein ROLLBACK steht hinter ihr, die Poolverbindung bleibt belegt,
  bis der Sperrinhaber endet. `mitTenant` setzt deshalb zusammen mit dem Tenant
  transaktionslokal `lock_timeout` = 5 s (Sperren werden sonst nur Millisekunden
  gehalten, die Transaktion ruft kein Netz auf; wer länger wartet, steht hinter
  einer hängenden oder fremden Transaktion, z. B. einer Migration) und
  `statement_timeout` = halbes Transaktionslimit (15 s, höchstens 30 s; eine
  einzelne Anweisung endet in der Datenbank, die Verbindung wird frei). Beide sind je Aufruf
  einstellbar (`sperrWartezeitMs`, `anweisungsdauerMs`). Die Abbrüche (55P03, 57014) beantworten Dienst und Dienstkern mit `503 ZEITLIMIT` und fester
  Meldung, ins Log nur der Code. Ebenso die beiden Zeitlimits von Prisma, die `mitTenant`
  aus dessen Sammelcode P2028 ableitet (`ZeitlimitFehler`): kein Platz oder keine Verbindung frei, bevor
  die Transaktion begann (`POOL_WARTEZEIT`, Überlast), und abgelaufenes
  Transaktionslimit (`TRANSAKTION_ABGELAUFEN`, zurückgerollt; auch mitten in einer Operation aus
  mehreren Abfragen wie `include` oder `upsert`). Jedes andere P2028 ist ein
  Programmierfehler (etwa `tx` nach dem Ende der Transaktion) und bleibt `500`. Nicht gesetzt: `idle_in_transaction_session_timeout`
  (zwischen zwei Anweisungen begrenzt das Prisma-Limit, dessen ROLLBACK dann
  sofort läuft).
- Grenze gleichzeitiger Transaktionen (FP-A8-04): Der Laufzeitpool hat 10 Verbindungen je Prozess.
  Je Tenant laufen höchstens 5 Transaktionen gleichzeitig, je Teil des Tenants, den der Aufrufer
  nennt (`teilId`, in tcms und fibu der Mandant; tcms leitet ihn mit `plaetzeVon` aus dem Akteur ab,
  Listen über viele Mandanten nennen keinen), höchstens 3 (`poolgrenzen` in `tenant.ts`; ohne Angabe
  jeweils die Hälfte, aufgerundet). Sonst belegen Anfragen eines Tenants, die aufeinander warten,
  den ganzen Pool, und andere Kanzleien warten mit. Weitere Aufrufe warten der Reihe nach, bevor
  sie eine Verbindung nehmen; Platz und Verbindung zusammen müssen in den 10 s frei werden, sonst
  `POOL_WARTEZEIT`. Der Platz wird mit der Verbindung frei, wie auch immer die Transaktion endet.
  Ein Aufruf aus einer offenen Transaktion heraus zählt mit, wartet aber nicht auf einen Platz.
  Sind sie und jede äußere beendet, wartet er wie jeder andere, auch wenn eine innere noch läuft.
  Eine Transaktion ohne `mitTenant` (Seed) zählt nie mit, auch nicht in dessen Callback.
- Tor vor den mandantenübergreifenden Listen (Portfolio, Arbeitskorb; `apps/api/src/tor.ts`): Eine
  solche Anfrage liest und rechnet bei großen Kanzleien Sekunden; ohne Grenze belegten zehn davon
  alle Poolverbindungen, und jede kleine Anfrage wartete mit. Je Prozess laufen höchstens zwei
  gleichzeitig, bis zu acht warten höchstens 6 s – vor `mitTenant`, also ohne Poolverbindung und
  ohne Transaktionslimit. Danach `503 ZEITLIMIT` mit `Retry-After: 6`, im Log der Grund
  `TOR_VOLL` bzw. `TOR_WARTEZEIT` (und je zugelassener Liste die Wartezeit `torMs`). Beendet der
  Aufrufer die Verbindung, wird sein Platz frei: wartend sofort, laufend nach dem nächsten Block von
  50 Mandanten. Zehn gleichzeitige Portfolios zu 500 Mandanten samt einer kleinen Nebenanfrage
  (Median): ein Platz 24 s / 25 ms, zwei 14 s / 70 ms, drei 13 s / 480 ms, ohne Tor 10 s / 4,9 s –
  ab zwei Plätzen begrenzt der eine JavaScript-Thread. Warten und Lesen bleiben so unter dem
  Zeitlimit der kanzleikonsole von 10 s je Aufruf.
- Stiller Ausfall der Datenbank (Host, Failover, Netz): Die Zeitlimits oben wirken
  nur, wenn die Datenbank noch antwortet. Die Verbindungen nutzen deshalb TCP-Keepalive
  (nach 10 s Stille; das Image bricht eine tote Verbindung nach rund 20 s ab) und 15 s
  Zeitlimit für den Verbindungsaufbau; der Laufzeitpool gibt eine Anweisung zusätzlich
  nach 35 s auf (`query_timeout`, über dem höchsten `statement_timeout`). Eine
  Verbindung, auf der danach noch eine Anweisung offen ist, kommt nie in den Pool
  zurück: Ihre Transaktion könnte noch offen sein, und die nächste Anfrage bestätigte
  deren Änderungen mit. Ebenso eine, auf der die Datenbank COMMIT oder ROLLBACK abgebrochen hat:
  Die nächste Anfrage scheiterte an der abgebrochenen Transaktion (25P02). Läuft das
  Transaktionslimit ab (30 s), schickt Prisma ein ROLLBACK und wartet auch darauf. Bleibt die
  Datenbank stumm, ohne dass Keepalive die Verbindung abbricht, gibt der Pool es erst nach
  weiteren 35 s auf: Die Anfrage endet dann rund 65 s nach Beginn der Transaktion mit
  `503 ZEITLIMIT`, und so lange sind Verbindung und Platz des Tenants belegt. Den Fehler des
  ROLLBACK verwirft der Adapter: Er entsteht in einem Zeitgeber, niemand behandelt ihn, und
  Node beendete den Prozess samt allen übrigen Anfragen. Die Datenbank rollt zurück, sobald
  die Verbindung schließt. Aus demselben Grund hört der Adapter selbst auf Fehler jeder neuen
  Verbindung: Fährt die Datenbank im Augenblick der Anmeldung herunter, tun das weder Pool noch
  Prisma. `GET /v1/health` prüft neben dem Pool für `akteur_jti` auch den
  Laufzeitpool (`pruefeLaufzeitpool`): Wird dort keine Verbindung frei, meldet es erst
  dann `fehler`, wenn seit 60 s (Transaktionslimit plus längste Anweisung) keine Antwort
  der Datenbank mehr kam – unter bloßer Überlast bleibt es `ok`.
- Ende der Transaktion (FP-A3-09): Prisma führt Teilabfragen einer Abfrage gleichzeitig aus und
  wartet nicht auf die übrigen, wenn eine scheitert. Der Adapter weist deshalb ab dem Absenden von
  COMMIT oder ROLLBACK jede weitere Abfrage dieser Transaktion ab, bevor sie die Datenbank
  erreicht. Sonst liefe sie vor der Rückgabe der Verbindung einzeln bestätigt und ohne Tenant,
  danach in der nächsten Transaktion, womöglich eines anderen Tenants. Scheitert eine solche
  Abfrage noch vor dem COMMIT, beantwortet PostgreSQL das COMMIT ohne Fehler mit ROLLBACK; der
  Adapter prüft die Antwort, und `mitTenant` scheitert, statt Erfolg zu melden.
- Tabelle `akteur_jti (jti PK, exp)`: nicht mandantengebunden, nur INSERT und
  Löschen abgelaufener Einträge.
- Audit: Kette **je Tenant**; Advisory-Lock je Tenant (nicht global); der Hash
  umfasst zusätzlich `tenant_id`, `actorName` und `programmId` (Kettenversion 2).
  Nach außen zählt die Position `pos` je Tenant lückenlos (1, 2, 3, …, unter der
  Sperre vergeben, `(tenant_id, pos)` eindeutig); Liste, Cursor, Kettenkopf,
  Kettenprüfung und Verläufe nennen nur `pos`. Der globale technische Schlüssel
  `seq` verlässt den Dienst nie: Lücken darin verrieten die Audit-Aktivität
  anderer Kanzleien (RT-03). Die Kettenprüfung verlangt lückenlose Positionen.

Es gibt noch keinen Echtbetrieb und keine Bestandsdaten. Die Migrationshistorie
beginnt mit dieser Stufe neu (eine neue Init-Migration ersetzt die bisherige).

## 5. Personen und Rollen

- Die Tabelle `Person` entfällt. Alle Personenfelder (`durchfuehrendId`,
  `gegengezeichnetVon`, `erfasstVon`, …) enthalten IDs der kanzleikonsole
  (Mitarbeiter oder Mandantenkontakt). Anzeigenamen löst die kanzleikonsole auf;
  das Audit speichert zusätzlich `actorName` aus `nam`.
- `Mandant` wird zum Anker: `id` = Mandanten-ID der kanzleikonsole, dazu
  `tenant_id`, `name`, `rechtsform` (von der kanzleikonsole beim Einrichten
  übergeben und per Endpunkt aktualisierbar). Schlüssel ist `(tenant_id, id)`:
  Das Anlegen verrät nie, ob dieselbe ID in einem anderen Tenant besteht. `berufstraegerId` und
  `bearbeitungId` entfallen; Zuständigkeit kommt aus `cli.bt` / `cli.hb`. Die Spalte `aktiv`
  bleibt ein Stammdatenfeld ohne Wirkung: Ob ein Mandat besteht, entscheidet allein die
  kanzleikonsole (Mandantenliste, `cli`, Kontaktrollen); kein Lesepfad und keine Operation
  filtert danach, kein Endpunkt setzt sie.
- Neu `MandantKontaktRolle (tenant_id, mandant_id, kontakt_id, rolle, funktion, aktiv)`:
  Rollen der Mandantenseite (`GESETZLICHER_VERTRETER`,
  `TAX_COMPLIANCE_BEAUFTRAGTER`, `MITARBEITER`). Pflege durch Personen mit
  `kannBearbeiten`. Ein Mandantenkontakt ohne aktive Rolle hat keinen Zugriff.
- Rechte (bisher `apps/web/src/server/rechte.ts`) wandern als reine Funktionen
  über den `Akteur` nach `packages/service`:
  - `kannLesen`: `KANZLEI` mit `cli.id == mandantId`; `MANDANT` mit aktiver Rolle
    beim eigenen Mandanten (Portal-Lesen wie bisher: GV, TCB; Aufgaben über
    Zuweisung).
  - `kannBearbeiten`: `KANZLEI` und (`rol.adm` oder `cli.bt` oder `cli.hb`).
  - `kannWuerdigen` (§ 153): `rol.bt` und (`rol.adm` oder `cli.bt`).
  - `kannVertraulichLesen` (vertrauliche Feststellungen, Fachkonzept §13):
    Kanzleileitung (`rol.adm`) immer, sonst `KANZLEI` mit `cli.id == mandantId`
    und (`cli.bt` oder `cli.hb` oder beteiligt nach `beteiligteVon`).
    Geschützt ist auf jedem Lesepfad mit Stichtag, was heute oder zum Stichtag
    vertraulich ist (`vertraulichGeschuetzt`, `kern/rueckrechnung.ts`).
  - Vier-Augen-Regeln unverändert (Personen-IDs verglichen).
- **Kanzleileitung liest alles** (Produktentscheidung Rey Koxha, 21.10.2026,
  tcms-s12): Eine Kanzleiperson mit Verwaltungsrecht (`rol.adm`, in der
  kanzleikonsole ADMIN und PARTNER; `liestAlleVertraulichen` in `rechte.ts`,
  gleichbedeutend mit `kannVerwalten`) liest vertrauliche Feststellungen samt
  Maßnahmen, Begründungen und §-153-Entscheidungen auf allen Lesepfaden –
  Feststellungen (Liste, Detail), Kontext mit Kennzahlen und Zeitraumzahlen,
  Kontrollen, Durchführung, Portfolio, Arbeitskorb, Länder-Monitor und
  tenantweites Audit mit Namen, Details und allen Hashes (§5.1) –, unabhängig
  von Beteiligung und Mandantenbezug. Die Regel gibt es genau einmal:
  `kannVertraulichLesen` fragt sie zuerst ab, die Beteiligten bestimmt nur
  `beteiligteVon`; jeder Lesepfad nutzt diese beiden Funktionen. Sie gibt nur
  Leserecht auf Inhalte: Mandantenpfade bleiben an `cli` gebunden (§3.3,
  `kannLesen`), Schreibrechte (`kannBearbeiten`, `kannWuerdigen`, Vier-Augen,
  `VERTRAULICH`) ändern sich nicht. Für alle anderen gilt RT-01 unverändert
  (nur Beteiligte, Maskierung wie bisher). Pfade ohne maskierte Variante – die
  Feststellungen des Länder-Monitors und Titel und Begründung vertraulicher
  Verwerfen-Anträge im Arbeitskorb – zeigen vertrauliche Inhalte nur der
  Kanzleileitung und allen anderen weiterhin nie, auch Beteiligten nicht; die
  CMS-Beschreibung (Bausteine, Snapshots für den Mandanten) nimmt vertrauliche
  Feststellungen für niemanden auf. Die Entscheidung ist eine
  Produktentscheidung; eine fachliche Prüfung gegen Fachkonzept §13 ist damit
  nicht verbunden.

### 5.1 Vertrauliche Feststellungen im Audit (tcms-s11, geändert tcms-s12)

Das tenantweite Audit (`GET /v1/audit`, `POST /v1/audit/pruefen`) lesen nur
Admins/Partner (`kannVerwalten`), meist ohne `cli`. Bis tcms-s11 sahen sie dort
alle Details, auch zu vertraulichen Feststellungen (Quelle, Klasse, Schwere,
Auswirkung, §-153-Entscheidung, Begründungen, Maßnahmentexte, Namen und IDs der
handelnden Personen). tcms-s11 maskierte diese Einträge für Admins ohne Bezug;
seit der Produktentscheidung vom 21.10.2026 (tcms-s12, §5) liest die
Kanzleileitung wieder alles. Entscheidung:

- **Wer Inhalte sieht:** dieselbe Regel wie der Lesepfad der Feststellung,
  `kannVertraulichLesen(akteur, mandant, beteiligteVon(f))` mit dem
  Mandantenbezug der Anfrage (`cli`). Die Kanzleileitung sieht alles, auch ohne
  oder mit fremdem Bezug: alle Einträge mit Namen, IDs und Details und alle
  Hashes (tcms-s12). Da heute nur sie das Audit liest, enthält die Liste derzeit
  keine maskierten Einträge; die Maskierung unten bleibt für einen künftigen
  Lesepfad anderer Personen erhalten und getestet (`leseAuditSeite`, die Seite
  ohne Verwaltungsprüfung, nur intern). Für alle anderen gilt: Ohne Bezug zu
  genau diesem Mandanten sieht niemand Inhalte – auch keine persönlich
  Beteiligten (ob sie den Mandanten noch betreuen, weiß nur die kanzleikonsole;
  fail closed). Mit Bezug gehören zuständige:r BT und Hauptbearbeitung nach
  Fachkonzept §13 zum Kreis; das Audit zeigt ihnen nie mehr als
  `GET …/feststellungen/{id}` derselben Person.
- **Was maskiert wird:** jeder Eintrag zu einer heute vertraulichen Feststellung
  (`objektTyp` `Feststellung`) und zu ihren Maßnahmen (`Massnahme`), auch aus der
  Zeit vor der Markierung. Andere Einträge, die nur die Nummer nennen
  (Gegenzeichnung, Folge eines Ereignisses, Nachkontrolle), bleiben (die Nummer
  ist auch in der maskierten Feststellung sichtbar).
- **Maskierte Variante (Positivliste):** `maskiert: true`, `pos`, `at`,
  `aktion` (Ereignisart), `objektTyp`, `objektId`, `programmId`, `mandantId`,
  `akteurArt` (`SYSTEM` nach `detail.systemakteur`, `MANDANT` bei einer
  Kontakt-ID mit Rolle im Tenant, sonst `KANZLEI`; ohne Akteur-ID `null`) und
  `vertraulich: true` – kein `actorId`, `actorName`, `detail`, `prevHash`,
  `hash`. Lesbare Einträge tragen `maskiert: false`.
- **Hashes:** Die Kette bildet ihre Hashes unverändert über die vollständigen
  Einträge. Die Liste gibt Hashes aber nur für Positionen **vor** der ersten für
  den Lesenden maskierten Position aus (`prevHash`/`hash` der Einträge und
  `kopf.hash` sonst `null`): Jeder spätere Hash hängt vom maskierten Inhalt ab,
  und Inhalte mit wenigen möglichen Werten (§-153-Entscheidung, Auswirkung,
  Schwere, Klasse, Personen des Tenants) ließen sich mit dem Hash des Eintrags
  oder eines Nachfolgers und den übrigen sichtbaren Feldern offline durchprobieren
  und bestätigen. Nur die Hashes des maskierten Eintrags wegzulassen genügte
  nicht (der Nachfolger verkettet sie).
- **Kettenprüfung:** unverändert vollständig über die gespeicherten Einträge;
  ihre Antwort nennt nur Status, Zahl, Positionen und einen festen Grund – auch
  ein Bruch an einem vertraulichen Eintrag ist mit `bruchBei` erkennbar.

Getestet in `packages/service/src/bereiche/lesepfade/audit-vertraulich.db.test.ts`
(Kanzleileitung ohne und mit fremdem Bezug: alles; Unbeteiligte und persönlich
Beteiligte ohne oder mit fremdem Bezug: maskiert; Beteiligte mit Bezug,
Nicht-Admins, Kettenprüfung, Fälschung), in
`packages/service/src/bereiche/lesepfade/kanzleileitung.db.test.ts` (alle
Lesepfade, tcms-s12) und in `apps/api/src/routen/lesepfade.db.test.ts`.

## 6. Nachweise

Die kanzleikonsole nimmt Dateien an (Virenscan, Journal, WORM) und meldet dem
Tax-CMS nur `{ dokumentId, dateiname, mime, groesse, sha256 }`. Das Tax-CMS
speichert diesen Verweis (Tabelle `Nachweis`) und gibt ihn zurück; Downloads
laufen über die kanzleikonsole. Die Demo-Oberfläche nutzt einen Ablage-Port
mit lokaler Dateiablage, der Dienst einen Port, der nur Verweise annimmt.
Für den Abgleich ihrer Verknüpfungen fragt die kanzleikonsole
`GET /v1/mandanten/{mandantId}/nachweise?dokumentId=` (nur Kanzleipersonen mit
Leserecht): alle Nachweise dieses Mandanten zur Dokument-ID mit ID,
Durchführung und `entfernt`; eine Dokument-ID eines anderen Mandanten ergibt
dieselbe leere Liste wie eine unbekannte.

Anlagen einer Ereignis-Meldung stehen als Verweis im Meldungs-Audit
(unveränderlich, nicht entfernbar). Für sie fragt die kanzleikonsole
`GET /v1/mandanten/{mandantId}/ereignis-anlagen?dokumentId=` (tcms-s11, nur
Kanzleipersonen mit Leserecht, `akteure: NUR_KANZLEI`): je Anlage einer Meldung
dieses Mandanten mit der Dokument-ID Ereignis-ID, Nummer, Status des Ereignisses
(auch `VERWORFEN`), SHA-256 und `entfernt` (derzeit immer `false`). Eine
„ungeklärte Anlage“ (Portal-Meldung mit unklarem Ausgang) gibt sie nur bei
leerer Liste frei. Abfragbar sind nur UUIDs (sonst `400`); der Vergleich mit
dem gespeicherten Verweis ignoriert Groß-/Kleinschreibung, weil ein verpasster
Treffer ein gebundenes Dokument freigäbe (fail closed). Fremde und unbekannte
Dokument-IDs ergeben dieselbe leere Liste. Ereignisse kennen keine
Vertraulichkeit (§10.2); die Antwort nennt nur, was Ereignisliste und -detail
derselben Person ohnehin zeigen, und nichts aus Feststellungen, die aus dem
Ereignis entstanden. Der Pfad ist ein eigenes Segment, weil
`ereignisse/anlagen` mehrdeutig zu `ereignisse/:ereignisId` wäre (Register und
Routentabelle weisen mehrdeutige Muster ab).

## 7. HTTP-Vertrag

- Basis `/v1`. JSON, UTF-8. Body höchstens 256 KiB (`413`). Antworten
  `{ ok: true, daten }` bzw. `{ ok: false, fehler: { code, meldung?, felder?, grund?, konflikt? } }`.
- Codes: `400 UNGUELTIG` (zod, mit `felder`: je Pfad deutsche Meldungen,
  `eingabeMeldung`; ebenso Eingaben, die die Datenbank
  nicht speichern kann – 22021, 22P05, 22P02, 22007, 22008 –, dann ohne `felder`, RT4-T-08),
  `401 NICHT_AUTHENTIFIZIERT`,
  `403 NICHT_BERECHTIGT` (mit fachlichem Grund, z. B. Vier-Augen),
  `404 NICHT_GEFUNDEN` (auch fremder Tenant/Mandant), `409 KONFLIKT`
  (Status hat sich geändert, Doppelentscheidung; ebenso jede gleichzeitige
  Änderung, die die Datenbank abweist – Verklemmung 40P01, Serialisierung 40001,
  verletzte Eindeutigkeit 23505 –, dann ist nichts geändert), `413 ZU_GROSS`,
  `503 ZEITLIMIT` (Zeitlimit der Datenbank – Sperre oder Anweisung, 55P03 bzw.
  57014, keine Verbindung frei oder Transaktionslimit abgelaufen, Abschnitt 4 –,
  ebenso zu viele gleichzeitige Portfolio- oder Arbeitskorb-Anfragen, dann mit
  Header `Retry-After` in Sekunden; nichts geändert, wiederholbar). Wo der
  Aufrufer den gesehenen Status mitschickt (Feststellung weiterschalten,
  `von`), ist ein auf diesem Stand fachlich gesperrter Schritt `400` mit
  Feldfehler, `409` nur die gleichzeitige Änderung.
- `grund` (Stufe 5) steht genau bei `403` und dort immer: ein Wert aus
  `VERWEIGERUNG_GRUENDE` (`BEARBEITEN`, `WUERDIGEN`, `VIER_AUGEN`,
  `VERWALTUNG`, `VERTRAULICH`, `DURCHFUEHREN`, `GEGENZEICHNEN`, `PARTEI`,
  `PORTAL_ROLLE`, `PORTAL_ZUGEORDNET`), je Wert eine Rechtefunktion des
  Dienstes; die kanzleikonsole wählt danach ihre feste Meldung. Erst nach der
  Sichtbarkeitsprüfung, nie an `404` (kein Existenz-Orakel). Die
  Rechte-Kennzeichen der Kontrolldurchführung tragen denselben Wert als
  `verweigerung` (`{ erlaubt, grund, verweigerung }`, `null` bei Erlaubnis oder
  wenn nur der Zustand entgegensteht – dann `409`); Kennzeichen und
  Schreiboperation rechnen mit derselben Rechtefunktion. `DienstFehler`
  erzwingt das (Typ und Konstruktor; ein 403 ohne Grund wird `500 INTERN`),
  `FehlerSchema` ebenso, ein statischer Test hält jede Stelle mit ihrem Grund
  fest (`packages/service/src/__tests__/verweigerung.test.ts`).
- `konflikt` (tcms-s10) steht höchstens bei `409`: ein Wert aus
  `KONFLIKT_GRUENDE`, nur an Endpunkten, deren Registereintrag ihn in
  `konflikte` nennt, und dort an jedem `409` (sonst nie). Bisher sind das
  `portalFreigabeCodeAnfordern` (`BEREITS_ERLEDIGT`, `CODE_GESPERRT`,
  `ZU_VIELE_CODES`, `ZWISCHENZEITLICH_GEAENDERT`), `portalFreigabeErteilen`
  (`BEREITS_ERLEDIGT`, `CODE_GESPERRT`, `CODE_FEHLT`, `CODE_ABGELAUFEN`,
  `VERSION_NICHT_VORGELEGT`, `INHALT_VERAENDERT`, `ZWISCHENZEITLICH_GEAENDERT`)
  und `portalMeldungErfassen` (`IDEMPOTENZ_ABWEICHUNG`, `ZWISCHENZEITLICH_GEAENDERT`,
  `ZU_VIELE_MELDUNGEN`);
  die kanzleikonsole wählt danach ihre feste Meldung. Wie `grund` erst nach der
  Sichtbarkeitsprüfung, nie an `404`. Erzwungen in vier Schichten:
  `DienstFehler` (nur `KONFLIKT`, nur über `konfliktMitGrund`), Register
  (`pruefeKonflikte` beim Laden, `fehlerSchemaFuer` für Antworten), Dienst (ein
  `409` mit fehlendem oder nicht genanntem Grund wird `500 INTERN`;
  `pruefeGegenRegister` vergleicht `konflikte` beim Start) und ein statischer
  Test über den Ablauf je Endpunkt (`packages/service/src/__tests__/konflikt.test.ts`).
- Idempotente Portal-Meldung (tcms-s10): `POST …/portal/ereignisse` nimmt optional
  `idempotenzSchluessel` (UUID der kanzleikonsole, je Meldung neu). Dieselbe Person
  meldet beim selben Mandanten mit demselben Schlüssel innerhalb von 24 h (echte
  Zeit) genau ein Ereignis: Eine Wiederholung mit gleichem Inhalt (SHA-256 der
  geprüften Eingabe) liefert dieselbe Antwort (`201`, dasselbe Ereignis, keine
  neue Nachricht, kein Audit), ein anderer Inhalt `409` mit
  `konflikt: IDEMPOTENZ_ABWEICHUNG`; nach 24 h gilt der Schlüssel als verbraucht.
  Gleiche Schlüssel laufen unter einer transaktionsgebundenen Sperre
  nacheinander; Tabelle `PortalMeldungIdempotenz` mit eindeutigem Index
  `(tenant_id, mandantId, personId, schluessel)`, RLS und für `tcms_app` nur
  SELECT, INSERT, DELETE. Rechte prüft der Dienst vor dem Schlüssel; der
  Schlüssel einer anderen Person liefert nie deren Ereignis. Vor dem Anlegen
  liest er die Rollen erneut unter `halteRollenFest` (eine gleichzeitig
  entzogene Rolle meldet nicht mehr). `benachrichtigen.name` ist ohne Wirkung
  und geht nicht in den Inhalts-Hash ein (adressiert wird nur über die ID).
- Mengenbegrenzung der Portal-Meldung (wie Codes, H1): höchstens 20 Meldungen je
  Person und Mandant in einer Stunde (echte Zeit, gezählt an den Audit-Einträgen
  der Meldungen unter einer Sperre je Person und Mandant), darüber `409` mit
  `konflikt: ZU_VIELE_MELDUNGEN`. Wiederholungen mit Idempotenzschlüssel zählen
  nicht. Abgelaufene Schlüssel der Person räumt die nächste Meldung.
- Datumswerte als ISO-8601-Strings, keine `Map`/`Set`/`Date` im JSON. Tage in
  Eingaben ab 1990-01-01, Monate ab 1900-01 (sonst `400 UNGUELTIG`).
- Lesen zu einem Stichtag: `?stand=YYYY-MM-DD`. Schreibende Endpunkte nehmen
  **keinen** Stichtag an und arbeiten immer auf dem aktuellen Stand.
  Stichtage, „heute“ und die Einordnung von Zeitpunkten (Einreichung,
  Abschluss, Erfassung, Audit, Jahr der Nummernkreise) folgen einheitlich dem
  Kalendertag in Europe/Berlin (`@tcms/domain`, `kalender.ts`): Ein Zeitpunkt
  um 00:30 Uhr gehört zum neuen Tag, das Ende eines Stichtags ist 24:00 Uhr
  Berliner Zeit.
- Ein historischer Stand ändert sich durch spätere Vorgänge nicht: Der Dienst
  rechnet ihn aus Zeitpunkten, versionierten Ständen und den späteren
  Audit-Einträgen zurück. Was der Altbestand nicht belegt, ist `null`, nie der
  spätere Wert. Geplante Durchführungen, die eine spätere Neuplanung entfernt
  hat, tragen `entfernt: true` (ihre `id` ist keine Durchführungs-ID); nennt
  das Audit die Perioden nicht lesbar, steht an der Kontrolle
  `planUnvollstaendig: true`. Bewusst heutige Werte: Kennzeichen `neuBewerten`,
  Kontaktrollen, Stammdaten, entfernte Nachweise (ausgeblendet) und der Text
  noch nicht eingefrorener Beschreibungen.
- Personen-IDs der kanzleikonsole für Vorbelegung und Anzeige (nie für
  Rechte): Schreibende Endpunkte nehmen sie im Body, lesende als Query –
  `GET …/einrichtung?berufstraegerId=&bearbeitungId=&vertretungId=`
  (Vorbelegung der Zuständigkeiten) und
  `GET …/beschreibung?stand=&berufstraegerId=&bearbeitungId=` (Baustein
  „Verantwortung"). Die Query ist Teil von `req.p` und damit von der
  Akteursbestätigung gebunden; nur UUIDs, unbekannte oder doppelte Parameter
  → `400`. Rechte kommen ausschließlich aus der Akteursbestätigung.
- „Heute“ kommt aus einer injizierten Uhr; `TCMS_DEMO_TODAY` wirkt nur in der
  Demo-Oberfläche, nie im Dienst.
- Antwort-Header: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  Keine CORS-Freigaben.
- `GET /v1/health`: nur Dienst-Token (nicht das des Portals, 3.5), liefert `{ ok, version, datenbank }` und seit
  dem 28. Dezember 2026 `vertragsstand`: SHA-256 über die Vertragsquellen ohne
  Tests, vom Build bestimmt (`apps/api/src/vertragsstand.ts`). Damit erkennt die
  kanzleikonsole einen Dienst mit anderem Vertrag und welche Seite älter ist; das
  strenge Lesen der Antworten bleibt.

**Endpunktregister (Stufe 2).** `packages/contract/src/endpunkte.ts` (`ENDPUNKTE`)
führt jeden Endpunkt genau einmal: Name, Methode, Pfadmuster, `akteure`
(zugelassene Akteursarten, Stufe 4), `portal`, `mandantenbezogen`, `akteur`
(nur `health` ohne Bestätigung), `paramsSchema`, `querySchema`/`bodySchema`
(oder `null`), `antwortSchema` (Schema von `daten`) und `erfolgStatus`. Der
Dienst registriert jede Route aus dem Register (`Routen.endpunkt`) und prüft
beim Start, dass Routentabelle und Register genau übereinstimmen (auch die
Akteursarten); sonst startet er nicht.

`akteure` ist die einzige Quelle der Zulassung: Standard `['KANZLEI']`,
`['KANZLEI', 'MANDANT']` nur für `/v1/ich`, `['MANDANT']` für alle
Portal-Endpunkte (`…/portal/…`, seit Stufe 5: Kanzleipersonen lesen und
schreiben über ihre eigenen Endpunkte, ein Portal-Endpunkt antwortet ihnen
`404`), `['SYSTEM']` nur für die drei Nachrichten-Endpunkte, leer nur bei
`health`. `pruefeAkteure` weist beim Laden des Vertrags unbekannte oder
doppelte Arten ab, ebenso `SYSTEM` neben einer Person oder auf einem
Mandantenpfad; `pruefePortal` weist jeden Registereintrag ab, der einen
Portal-Pfad nicht genau `MANDANT` öffnet oder `MANDANT` außerhalb des Portals
und `/v1/ich` zulässt. `portal` ist abgeleitet (`akteure` enthält `MANDANT`) und bleibt
nur für bestehende Aufrufer (Client der kanzleikonsole); entschieden wurde
gegen zwei Felder mit eigener Bedeutung, damit eine Definition sich nicht
widersprechen kann.

**Postausgang (Stufe 4).** Der Zustell-Worker der kanzleikonsole holt mit dem
Systemakteur `GET /v1/nachrichten/offen?limit=&nach=` (1–100, Standard 50,
Bestätigungscodes zuerst, dann die übrigen, jeweils älteste zuerst) und meldet
`POST /v1/nachrichten/:nachrichtId/zugestellt` (idempotent für Nachrichten des
eigenen Tenants; unbekannte und fremde IDs `404`). Kann er eine Nachricht nicht
zustellen (Empfänger gehört nicht zum Mandanten, kein bestätigter Portalzugang,
Frist abgelaufen), meldet er `POST /v1/nachrichten/:nachrichtId/unzustellbar`
mit `{ grund }`
(`EMPFAENGER_UNGUELTIG`, `KEIN_PORTALZUGANG`, `ABGELAUFEN`, `SONSTIGES`): Das
setzt `unzustellbarAm`/`unzustellbarGrund`, leert `code` und `text` wie die
Zustellung, die Nachricht wird nicht mehr ausgeliefert, Audit
`tcms.nachricht.unzustellbar` (Zweck, Empfänger-ID, Grund, keine Inhalte).
Idempotent mit demselben Grund; ein anderer Grund → `409`. Eine verworfene
Nachricht, die nie ausgeliefert wurde (`abgerufenAm` leer), ist weder
zustellbar noch unzustellbar zu melden (`409`, CHECK; H2). Zugestellt und
unzustellbar schließen sich aus (`409` in beide Richtungen, unter Zeilensperre
geprüft, zusätzlich CHECK). **Meldepflicht:** Jede dauerhaft gescheiterte
Nachricht ist als `unzustellbar` zu melden (auch `ABGELAUFEN`, `SONSTIGES`),
offen bleibt nur, was noch einmal versucht wird. Nachrichten ohne Code
verfallen nicht; ohne Meldung liefert jeder Abruf sie erneut, sie belegen
Plätze im `limit`, und die Kanzlei sieht keinen Fehlschlag. Damit ein solcher
Rückstau nichts verdeckt, kommen Codes zuerst, und `nach` (optional, ID der
letzten Nachricht des vorigen Abrufs, auch wenn sie inzwischen abgeschlossen
ist; unbekannte und fremde IDs `404`) setzt dahinter fort. Ein Lauf beginnt
ohne `nach` und endet mit einer leeren Liste. Wo die Kanzlei Freigaben sieht
(Freigabenhistorie, CMS-Beschreibung, Risikoakzeptanz), trägt jede Freigabe
`zustellung`: Status der jüngsten Nachricht an den aktuellen Empfänger
(`OFFEN`, `ZUGESTELLT`, `UNZUSTELLBAR` mit `grund`, `VERWORFEN`; Zweck und
Zeitpunkte, keine Inhalte; `null` ohne Nachricht und im historischen Stand),
damit sie bei „unzustellbar" neu adressieren kann. Eine
offene Nachricht ist nach `zweck` diskriminiert und trägt `mandantId`,
`empfaengerId`, `empfaengerArt` (`KONTAKT` für die drei Freigabe-Zwecke,
`KANZLEI` für `EREIGNIS_GEMELDET`), `daten` (Vorlagendaten: `freigabeId`,
`art`, `titel`, `version`; beim Code zusätzlich `code`, `gueltigBis`,
`sha256`; beim Ereignis `ereignisId`, `nummer`, `titel`, `typ`,
`gemeldetVonId`) und `betreff`/`text` als Rückfall. Ein Code steht im Klartext
nur in der offenen Nachricht (Spalte `code` und Rückfalltext `text`, nie in den
gespeicherten `daten`, nie in Antworten außer dem Abruf durch den Systemakteur,
nie in Logs oder Audit). Zustellung leert `code` und `text`; gilt ein Code nicht mehr
(Freigabe erledigt, Code abgelaufen, ersetzt, gesperrt, neu adressiert,
Freigabe eines anderen Mandanten, Empfänger keine aktive gesetzliche Vertretung
mehr), liefert der Abruf die Nachricht nicht mehr
aus und leert sie (`verworfenAm`, Audit `tcms.nachricht.verworfen` mit Grund).
Ausgeliefert wird nur, was geprüft ist (Kandidaten und je Abruf die ältesten
1 000 offenen Code-Nachrichten); eine Nachricht, deren gespeicherte
Vorlagendaten den Vertrag verletzen (Titel sind einzeilig, RT4-T-03), wird
ebenso verworfen (Grund `DATEN_UNGUELTIG`). CHECKs in der Datenbank erzwingen
Empfängerart je Zweck, Codeformat, leeren Klartext nach Zustellung,
Unzustellbarkeit oder Verwerfen, den Grund genau bei „unzustellbar" und den
Ausschluss von zugestellt und unzustellbar. Pfadparameter prüft er nach der
Mandantenbindung mit `paramsSchema` (`400`). Die API-Tests prüfen jede Antwort
gegen `antwortSchema` bzw. `FehlerSchema`. Antwortschemas sind streng
(unbekannte Felder abgewiesen), außer dem Inhalt eingefrorener
CMS-Beschreibungen (Snapshot, `BausteinSatzSnapshotSchema`: später ergänzte
Felder optional, weil der SHA-256 den Inhalt festschreibt). Die lebenden
Bausteine sind streng, und neue Snapshots entstehen nur in dieser strengen
Form. Ebenso prüfen Antworten mit gespeicherten Ereignis-Anlagen
(`AnlageGespeichertSchema`: Detail, `ereignisAnlageLesen`) den Dateinamen nur
nach der früheren Zeichenregel (`DATEINAME_GESPEICHERT_UNZULAESSIG`), weil die
Anlagen im hash-verketteten Meldungs-Audit stehen; neue Verweise prüft die
strengere Regel (`gueltigerDateiname`: `DATEINAME_UNZULAESSIG`, kein Leerraum am
Rand, kein Punkt am Ende, keine Leerraumfolge über drei Zeichen, Länge in
UTF-16-Einheiten, sichtbarer Inhalt). Freitexte einer Eingabe weisen NUL,
einzelne Surrogate, die übrigen Steuerzeichen außer TAB, LF und CR (C0, DEL,
C1), die expliziten Richtungssteuerzeichen U+202A–U+202E und U+2066–U+2069,
Zeilen- und Absatztrenner, die veralteten Formatzeichen U+206A–U+206F, BOM im
Text, Interlinear-Anmerkungen U+FFF9–U+FFFB und Tag-Zeichen außerhalb einer
Emoji-Flagge ab (`400`, tcms-s9, `TEXT_UNZULAESSIG`); Mindestlängen zählen
sichtbare Zeichen (`sichtbareLaenge`). Einzeilige Texte prüfen zusätzlich
Zeichenstapel (kombinierende Zeichen am Anfang oder mehr als vier
hintereinander). Gespeicherte Freitexte in Antworten (Entwurf, Abschnitte,
Snapshots) prüfen nur die Länge. Die kanzleikonsole
speist ihren Client direkt aus einem Eintrag.

## 8. Betrieb (Stufe 2, in der kanzleikonsole)

Wie Signal (`TCMS_DEPLOYMENT=managed|external|disabled`, Compose-Profil,
Modulschalter `tcms`), mit diesen Abweichungen von Signal: internes Netz
(`internal: true`) zwischen App und Tax-CMS, eigene Datenbank und eigene Rollen,
Image per Digest gepinnt plus Signaturprüfung, Antwortgrößen begrenzt,
Token- und Schlüsselrotation mit Überlappung, ein Vertragstest gegen den echten
Dienst.

Produktions-Images (RT-04, Advisories in Werkzeugen; Betriebsschnittstelle
Stufe 2). Ein `Dockerfile` mit zwei Zielen, eigene Basisimage-Digests
für das Tax-CMS, ohne Parser-Direktive (`# syntax=`,
`# escape=`, `# check=`). `pnpm image:pruefen` verlangt je Basisimage genau eine
globale `ARG` mit dem gepinnten Wert und lässt `--from=` (COPY, `RUN --mount`)
nur aus einem früheren Stage zu; die Regeln gegen Werkzeuge und Downloads in
den ausgelieferten Stages sind eine Heuristik über den Anweisungstext und
ersetzen das Review nicht:

- **`tcms-api`** (Node 24 Alpine): Der Build-Schritt bündelt `apps/api` mit allen
  Workspace-Paketen zu `dist/server.mjs` (esbuild, nur dort), erzeugt den
  Prisma-Client und stellt mit `pnpm deploy --prod --no-optional` die
  Laufzeitabhängigkeiten zusammen; `apps/api/scripts/laufzeit.mjs` bricht ab,
  wenn `tsx`, `esbuild`, die Prisma-CLI oder -Engines, TypeScript, Vitest,
  Workspace-Kopien (Seeds, Demo) oder eine `.env` im Baum liegen. Das Image
  enthält weder pnpm, npm, Corepack noch Yarn, läuft als UID/GID 10001 mit
  schreibgeschützten Dateien (Root-Dateisystem schreibgeschützt möglich), lauscht
  auf 3200 und bringt `node /app/healthcheck.mjs` mit (Token eines Aufrufers mit
  `KANZLEI` oder `SYSTEM` aus der Umgebung, dazu `TCMS_ACTOR_PUBLIC_KEYS`, 3.5;
  Exit 0/1, keine Werte). `TCMS_VERSION` (Image-Tag) ist die Version von
  `/v1/health`. Der Start bricht bei ungültiger Konfiguration oder unsicherer
  Laufzeitverbindung (`pruefeLaufzeitverbindung`) ab und nennt keine Werte;
  `SIGTERM` lässt laufende Anfragen höchstens 20 s zu Ende laufen (Frist für Anfragen und
  Aufräumen zusammen, danach höchstens 2 s Aufräumen und Exit 1). Langsame Clients: Header
  nach 10 s, ganze Anfrage nach 30 s (`408`, Prüfraster 1 s), höchstens 1 024 Verbindungen.
  `TCMS_LOG_LEVEL` (`info|warn|error`) ist optional. `pnpm api` startet in der
  Entwicklung weiter über `tsx` (devDependency). Pflichtvariablen:
  `TCMS_SERVICE_TOKENS`, `TCMS_ACTOR_PUBLIC_KEYS`, `TCMS_CODE_SCHLUESSEL`
  (unten) und `DATABASE_URL` (Rolle `tcms_app`).
- **`tcms-migrate`** (`postgres:18-alpine`, ohne Node und Prisma-CLI, UID 70):
  `packages/db/betrieb/migrate.sh` ohne Argumente, idempotent, Abbruch bei jedem
  Fehler. (1) Bootstrap als Superuser (`TCMS_DB_SUPERUSER_URL`) aus
  `prisma/init/rollen.psql` – derselben Datei, die `01_bootstrap.sql` in der
  Entwicklung einbindet; psql liest `TCMS_DB_OWNER_PASSWORD` und
  `TCMS_DB_APP_PASSWORD` selbst (`\getenv`) und setzt sie mit `format('%L')`,
  nachdem die Transaktion Anweisungsprotokoll (auch die Stichproben je
  Anweisung und je Transaktion), Aktivitätsanzeige, `auto_explain` und
  `pg_stat_statements` abgeschaltet hat. Gleichzeitige Bootstraps laufen
  nacheinander, auch gegen verschiedene Datenbanken desselben Clusters (Sperre
  auf dem gemeinsamen Katalog `pg_authid`). Mit der Datenbank verbinden dürfen
  sich nur `tcms_owner`, `tcms_app` und Superuser (`REVOKE CONNECT … FROM
PUBLIC`); ob `tcms_app` andere Datenbanken desselben Clusters erreicht, regelt
  der Clusterbetrieb (pg_hba.conf bzw. CONNECT in den Nachbardatenbanken), nicht
  der Bootstrap. (2) Migrationen als `tcms_owner` (`TCMS_DB_OWNER_URL`) in
  einer psql-Sitzung unter Advisory-Lock, Ledger `_prisma_migrations` mit den
  Spalten von Prisma und SHA-256 der `migration.sql`; abweichende Prüfsumme,
  unvollständige oder dem Image unbekannte Migration → Abbruch; jede Migration
  mit ihrem Ledger-Eintrag in einer Transaktion, Migrationsdateien ohne
  jeden Backslash (psql führt Metabefehle wie `\!` auch mitten in einer Zeile
  aus; Backslash in Literalen über `chr(92)`, RT2-T-01), ohne NUL und ohne
  eigene Transaktionssteuerung (ein Lexer wie der von psql erkennt jede
  Anweisung auf oberster Ebene, die mit BEGIN, START, COMMIT, END, ROLLBACK,
  ABORT, SAVEPOINT, RELEASE oder PREPARE TRANSACTION beginnt; Literale,
  Kommentare und plpgsql-Rümpfe zählen nicht). Jede Datei wird vor der ersten
  Verbindung genau einmal gelesen; geprüft, gehasht und ausgeführt werden
  dieselben Bytes. Außerhalb der Migrationstransaktionen ist die Sitzung
  schreibgeschützt (`default_transaction_read_only`, jede Migration in
  `BEGIN READ WRITE`): Verließe eine Migration ihre Transaktion doch, wäre nur
  ihr Teil bis zum eigenen COMMIT festgeschrieben, jede weitere Änderung
  scheiterte, und der Ledger-Eintrag entfiele (Exit 3). Jeder psql-Aufruf erbt
  eine geleerte Umgebung: nur PATH, Locale und die PG*-Werte seiner Rolle, der
  Bootstrap zusätzlich die beiden Rollenpasswörter; die Migrationssitzung sieht
  weder die Superuser-URL noch fremde Passwörter. Der Läufer exportiert selbst
  nichts, und Umgebungseinträge, deren Name kein Shell-Bezeichner ist (`A.B`),
  entfernt `env -u` vor psql. TLS: nur `?sslmode=…` in den URLs; für
  `verify-ca`/`verify-full` nennt `TCMS_DB_SSLROOTCERT` die CA-Datei
  (absoluter Pfad) oder `system` (nur mit `verify-full`), psql erhält sie als
  `PGSSLROOTCERT`; ohne sie bricht der Läufer vor jeder Verbindung ab, statt
  auf einen undokumentierten Pfad im Heimatverzeichnis zu hoffen. (3) Prüfung
  (`betrieb/pruefung.sql`): `tcms_app` kein Superuser, NOBYPASSRLS, keine
  Mitgliedschaft, besitzt nichts, kein TRUNCATE/REFERENCES/TRIGGER, Audit nur
  anhängen (Rechte je Spalte eingeschlossen: `has_any_column_privilege`), PUBLIC
  ohne CONNECT; ENABLE+FORCE RLS mit Policy auf allen Tabellen außer Ledger und
  `akteur_jti`. Kein Passwort steht je in einer Kommandozeile (URLs werden in der
  Shell zerlegt und als `PG*`-Umgebung übergeben) oder in der Ausgabe. Kein Seed.
- Sicherung nur mit einer Rolle, die RLS umgeht (Superuser oder eigene Rolle nur
  für Sicherungen), nie mit `pg_dump --enable-row-security`: Das endet ohne
  Fehler, sichert wegen `FORCE` aber keine Zeile der Mandanten. Nach jeder
  Rücksicherung läuft `tcms-migrate` (README „Sicherung und Rücksicherung“).

**Pflichtvariable `TCMS_CODE_SCHLUESSEL` (nur `tcms-api`, Hinweis H5 aus
RT4).** Schlüssel der Bestätigungscodes: Gespeichert wird je Code nur ein an
die Freigabe gebundener HMAC-SHA-256 und die daraus abgeleitete Kennung des
Schlüssels (`codeSchluesselId`), nie der Schlüssel.

- **Nur `tcms-api`:** nicht an `tcms-migrate`, nicht an den Healthcheck und
  nicht an app oder worker der kanzleikonsole; nie im Image, in Build-Argumenten
  (`pnpm image:pruefen` weist `SCHLUESSEL` in `ENV`/`ARG` ab), in Logs oder in der
  Datenbank. Ablage in der geheimen `.env` (Modus 0600) bzw. als Secret.
- **Format:** kommagetrennte Liste (Leerraum um die Kommas wird entfernt); je
  Eintrag 32–512 Zeichen aus `A-Z a-z 0-9 - . _ ~ + /`, `=` nur am Ende,
  mindestens 8 verschiedene Zeichen, kein Platzhalter, keine Dubletten, kein
  Eintrag gleich einem Token aus `TCMS_SERVICE_TOKENS`. Der Eintrag wirkt als
  UTF-8-Zeichenkette (nicht base64-dekodiert); anders kodiert ist es ein anderer
  Schlüssel. Der erste Eintrag signiert neue Codes, alle prüfen.
- **Erzeugung:** je Eintrag 32 Zufallsbytes, z. B. `openssl rand -base64 32`
  oder `crypto.randomBytes(32).toString('base64url')`, unabhängig von den
  Tokens; einmal beim Einrichten (`tcms setup`), idempotent – ein vorhandener
  Schlüssel wird nie neu erzeugt, sonst laufen alle offenen Codes ab.
- **Start:** Fehlt die Variable oder ist sie ungültig, endet der Dienst mit
  Exit 1 und `TCMS_CODE_SCHLUESSEL: <Grund>` ohne Wert; das Startlog nennt nur
  die Anzahl (`codeSchluessel: n`).
- **Rotation mit Überlappung:** neuen Schlüssel vorn einfügen (`NEU,ALT`) und
  `tcms-api` neu starten; frühestens nach 7 Tagen (Gültigkeit eines Codes) `ALT`
  entfernen und erneut starten. Wird `ALT` früher entfernt, gelten seine offenen
  Codes als abgelaufen (`409`, kein Fehlversuch) und müssen neu angefordert
  werden (höchstens 5 je Freigabe und Kontakt in der Stunde, H1).
- **Verlust oder Kompromittierung:** einen neuen Schlüssel ohne den alten setzen
  und neu starten. Es gehen keine Daten verloren: offene Codes gelten als
  abgelaufen, der nächste Abruf verwirft ihre Nachrichten (`CODE_ABGELAUFEN`),
  Empfänger fordern neue Codes an. Bei Kompromittierung zusätzlich prüfen, ob
  die Datenbank abgeflossen ist: Mit Schlüssel und `codeHash` sind die 10⁶
  möglichen Codes offline prüfbar (online bleibt es bei 5 Fehlversuchen je
  Freigabe).

Migrationen laufen damit in einem getrennten, kurzlebigen Schritt als
`tcms_owner`; der laufende Dienst kennt nur `DATABASE_URL` der Rolle
`tcms_app`. CI (`.forgejo/workflows/ci.yml`): Lieferketten-Prüfung vor jeder
Installation, frozen Lockfile, Typecheck, Tests (mit PostgreSQL 18 zweimal auf
derselben Datenbank, aufgebaut mit `tcms-migrate`), Laufzeit-Simulation des
Images, gitleaks und `pnpm audit --prod` (`.forgejo/workflows/security.yml`,
zusätzlich täglich mit dem ganzen Abhängigkeitsgraphen als Nachweis), Build
beider Ziele; nur auf Tags
Trivy-Gate, SBOM, Push nach `${REGISTRY}/taxtronik/tcms-{api,migrate}` und
Ausgabe der Digests für das signierte Release-Manifest der kanzleikonsole.
`scripts/vertrag-export.mjs` liefert Commit und SHA-256 je Vertragsdatei im
Format von `VENDOR.json` der kanzleikonsole, mit `--paket domain` ebenso für
`packages/domain/src` ohne `audit.ts` (Labels, Formatierung und Katalog für die
Oberflächen der kanzleikonsole, Stufe 3).

Bekannte Grenzen der Images: Das Migrations-Image erbt vom PostgreSQL-Image
dessen Server-Programme und dessen `VOLUME` (eine anonyme Volume je Container,
ohne Inhalt). Der Laufzeitbaum des Dienstes ist rund 100 MB groß, überwiegend
die Laufzeit von `@prisma/client` für alle Datenbanktypen. Antworten prüft zur
Laufzeit nur der Bereich `lesepfade` gegen den Vertrag; für alle übrigen
sichern die API-Tests die Übereinstimmung.

## 9. Sicherheitsbefunde des Prototyps, die diese Stufe behebt

| ID    | Befund                                                                                                        | Behebung                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS-01 | Entwicklungs-Anmeldung auch in Produktion möglich (`TCMS_DEV_LOGIN=1` in `.env.example`)                      | Dienst kennt keine Anmeldung; Demo-Login nur in `apps/web`, verweigert mit `NODE_ENV=production`                                                                                        |
| TS-02 | Platzhalter-`SESSION_SECRET` erfüllt die Längenprüfung                                                        | entfällt im Dienst; Demo lehnt bekannte Platzhalter ab                                                                                                                                  |
| TS-03 | Jede Kanzleiperson liest jeden Mandanten und jeden Nachweis                                                   | Mandantenbindung (3.3), `kannLesen`                                                                                                                                                     |
| TS-04 | Feststellung mit Steuerwirkung „NEIN“ durch Nicht-Berufsträger umgeht § 153                                   | Anlegen mit „NEIN“ nur mit `kannWuerdigen`, sonst „OFFEN/zu würdigen“                                                                                                                   |
| TS-05 | Prüfungen vor der Transaktion, unbedingte Updates: Doppelentscheidungen, Versionsgabelung, doppelte Programme | Prüfung und Änderung in derselben Transaktion mit Zeilensperre bzw. bedingtem Update; eindeutige Schlüssel (`(kontrolle_id, version)`, `(risiko_id, version)`, ein Programm je Mandant) |
| TS-06 | Jede:r GV kann eine fremd adressierte Freigabe an sich ziehen; Nachrichten über Namen zugeordnet              | Freigabe nur durch den Empfänger; Neuadressierung als eigene, auditierte Aktion durch die Kanzlei; Zuordnung über IDs                                                                   |
| TS-07 | Historischer Stichtag nur teilweise serverseitig schreibgeschützt                                             | Schreibende Endpunkte ohne Stichtag (Abschnitt 7)                                                                                                                                       |
| TS-08 | Globaler Audit-Lock serialisiert alle Schreibvorgänge                                                         | Lock und Kette je Tenant                                                                                                                                                                |
| TS-09 | Anhang-Download von Ereignissen ohne Integritätsprüfung; Nachweis-Download nicht auditiert                    | Downloads laufen über die kanzleikonsole (Abschnitt 6)                                                                                                                                  |
| TS-10 | Audit-Hash deckt `actorName` und `programmId` nicht ab                                                        | Kettenversion 2 (Abschnitt 4)                                                                                                                                                           |
| TS-11 | Datenbank-Container mit Standardpasswort auf allen Schnittstellen                                             | Compose nur für Entwicklung, Port an `127.0.0.1` gebunden                                                                                                                               |

## 10. Bekannte Restrisiken

### 10.1 RLS schützt nicht gegen SQL-Injection derselben Rolle (RT-02)

Der Tenant-Kontext `tcms.tenant_id` ist ein gewöhnlicher GUC, den jede Rolle mit
`set_config` setzen kann. Wer beliebiges SQL als `tcms_app` ausführt – über eine
SQL-Injection oder mit den Zugangsdaten der Laufzeitrolle –, liest und schreibt
damit jeden Tenant; RLS hält das nicht auf. Eine konkrete Injection ist nicht
bekannt (Angriffsdurchlauf vom 2026-10-19). Entscheidung des
Produktverantwortlichen: das Restrisiko dokumentieren und die Voraussetzung
„keine Injection" maschinell absichern. Eine fälschungssichere Tenant-Bindung
(z. B. Bindung je Transaktion über eine `SECURITY DEFINER`-Funktion von
`tcms_owner` in eine für `tcms_app` nicht schreibbare Tabelle, oder eine Rolle je
Tenant) bleibt eine Option für Stufe 2.

Gegenmittel:

- **Parametrisierte Abfragen erzwungen.** Der statische Test
  `packages/db/src/__tests__/roh-sql.test.ts` prüft alle Quelltexte (Apps, Pakete,
  Seed, Skripte) mit dem TypeScript-Parser: kein `$queryRawUnsafe` oder
  `$executeRawUnsafe`, kein `Prisma.raw`, `sql.raw` oder `.raw(…)`;
  `$queryRaw`/`$executeRaw` nur als Tagged Template (Werte werden Parameter), auch
  ohne Alias aus einer Destrukturierung; keine rohen Bausteine im Template
  (`Prisma.sql` nur als Tag, nie `Prisma.sql([text])` oder `new Prisma.Sql(…)`,
  `Prisma.join` nur mit festen Literalen als Trenner, Präfix und Suffix,
  Prisma-Bausteine nur über `Prisma.…`, nie importiert oder destrukturiert);
  `pg`-Abfragen nur mit festem SQL-Text; `set_config` und `tcms.tenant_id` nur in
  `packages/db/src/kontext.ts` (Implementierung, mit fibu geteilt) und
  `packages/db/src/tenant.ts` (Bindung an die Werte von tcms). Ausnahmen nur für Tests und den Seed, je Datei und
  Regel begründet; Laufzeitcode kann nicht freigestellt werden.
- **Prüfung des Kontexts vor dem Commit.** `mitTenant` prüft nach dem Callback in
  derselben Transaktion, dass `tcms.tenant_id` noch genau der gesetzte Tenant ist;
  sonst Rollback, `TenantFehler` (Dienst: `500 INTERN`) und eine Log-Zeile
  `tenant_kontext_veraendert` ohne Details. Das Ergebnis des Callbacks verlässt
  die Transaktion nicht. Grenze: Beliebiges SQL kann den Kontext vor dem Commit
  zurücksetzen. Die Prüfung fängt ein versehentliches oder naives Umsetzen ab; eine
  Sicherheitsgrenze gegen einen Angreifer mit SQL ist sie nicht.
- **Audit nur anhängen.** `tcms_app` hat auf `AuditEvent` weder UPDATE noch
  DELETE: Auch mit SQL lässt sich die Kette weder umschreiben noch kürzen.
  Anhängen bleibt möglich; der Hash bindet Inhalte, er authentifiziert keine
  Person (Abschnitt 4).
- **Zugangsdaten und Netz.** `DATABASE_URL` nur im Dienst, Datenbank nur im
  internen Netz (Abschnitt 8).

Bekannte Restfälle (als solche gekennzeichnet in
`packages/service/src/__tests__/redteam/rls-tenant-pivot.db.test.ts`): reiner
SQL-Zugriff der Rolle außerhalb von `mitTenant`; Umsetzen und Zurücksetzen des
Kontexts innerhalb derselben Transaktion.

### 10.2 Weitere bekannte Grenzen

- **Audit-Position (RT-03).** `pos` gehört nicht zum Hash (Kettenversion 2); die
  Kettenprüfung verlangt sie lückenlos. Eine Änderung setzt UPDATE-Rechte voraus,
  die die Laufzeitrolle nicht hat. Der globale Schlüssel `seq` bleibt in der
  Datenbank lesbar (nur mit SQL, siehe 10.1).
- **Objekt-IDs.** Prisma erzeugt die IDs im Client. Seit dem 17.11.2026 sind sie
  cuid2 (`@default(cuid(2))`, ein Hash ohne ablesbare Bestandteile); cuid
  Version 1 trug Zeitstempel, einen prozessweiten Zähler über alle Tenants und
  einen Fingerabdruck des Hosts – derselbe Seitenkanal wie `seq` (Zahl der
  zwischen zwei eigenen Objekten angelegten Zeilen anderer Kanzleien). Bereits
  vergebene v1-IDs bleiben gültig und nennen weiter ihren Entstehungszeitpunkt
  und Zählerstand; die Vertragsmuster nehmen beide Formen an. Ein statischer Test
  (`packages/db/src/__tests__/objekt-ids.test.ts`) weist `cuid()` ohne Version
  ab.
- **Vertraulichkeit (RT-01)** gilt für die Feststellung selbst. Texte außerhalb der
  Feststellung bleiben für alle mit Leserecht sichtbar: Beschreibung und Folgetexte
  eines Ereignisses, aus dem eine Feststellung entstand, der Ergebniskommentar einer
  Durchführung mit Befund, die für eine Nachkontrolle gewählte Kontrolle.
  Das Portal nennt die Nummer der Feststellung nicht: Die Periodenbezeichnung
  einer Nachkontrolle ist neutral (ältere Einträge gibt es über
  `periodeFuerPortal` aus), die Nummer steht nur im Anlass der Kanzlei-Antworten.
  Eine eingefrorene CMS-Beschreibung (Snapshot, unveränderlich) behält eine
  Feststellung, die erst nach dem Einfrieren vertraulich wurde; neue Versionen
  nehmen vertrauliche Feststellungen nie auf. Die Kanzleileitung
  (Admins/Partner) liest seit tcms-s12 alle vertraulichen Inhalte auf allen
  Lesepfaden, im tenantweiten Audit auch ohne Bezug (§5, §5.1). Gegenüber der
  Kanzleileitung schützt die Vertraulichkeit damit nicht mehr: Wer in der
  kanzleikonsole ADMIN oder PARTNER ist (`rol.adm` der Akteursbestätigung), liest
  jede vertrauliche Feststellung des Tenants; die kanzleikonsole vergibt diese
  Rollen entsprechend eng.
- **Hash im Ereignisdetail (tcms-s11, behoben).** `GET …/ereignisse/{id}` nennt
  den Ketten-Hash des Meldungs-Audits (`meldung.hash`) nur der Kanzleileitung
  (`liestAlleVertraulichen`), die das Audit ohnehin vollständig liest; für alle
  anderen ist er `null` – dieselbe Regel wie die Audit-Liste (§5.1: keine
  Hashes, die maskierte Inhalte bestätigen ließen). Die frühere Duldung trug
  nicht: Mit `kannBearbeiten` setzt eine Person über `erfasseEreignis` beliebig
  viele Anker mit vollständig bekanntem Inhalt, die Abstände der `pos` zählen
  die Einträge dazwischen, und Objekt-ID, Nummer und Fristen einer vertraulichen
  Feststellung nennt schon die maskierte Liste; ein ungeschlüsselter Hash hätte
  damit eine vertrauliche §-153-Entscheidung zwischen zwei eigenen Meldungen
  offline bestätigen lassen. Die Verlaufspositionen `pos` des Ereignisses
  bleiben sichtbar; ohne Hash bestätigen sie keinen Inhalt.
- **Ereignisnummern im Portal.** Seit sie je Programm laufen (§4), zeigen sie
  einem Mandantenkontakt nur das Aufkommen des eigenen Mandanten (alle Quellen,
  auch die nicht im Portal sichtbaren). Nummern aus der Zeit davor bleiben
  unverändert (je Tenant eindeutig, also auch je Programm).

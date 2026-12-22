// =============================================================================
// Tor vor den mandantenübergreifenden Listen (Portfolio, Arbeitskorb; Befund 4).
//
// Eine solche Anfrage liest und rechnet je nach Kanzlei Sekunden. Ohne Grenze
// belegten zehn davon alle Poolverbindungen, und jede kleine Anfrage wartete
// mit. Am Tor warten sie vor `mitTenant`, also ohne Poolverbindung und ohne
// Transaktionslimit; wer keinen Platz bekommt, erhält `503 ZEITLIMIT` mit
// `Retry-After`. Bricht der Aufrufer ab, wird sein Platz frei: wartend sofort,
// laufend mit dem Ende seiner Transaktion (`RoutenKontext.abbruch`).
//
// Grenzen gemessen mit zehn gleichzeitigen Portfolios zu 500 Mandanten: Ab zwei
// Plätzen rechnet der eine JavaScript-Thread fast durchgehend. Dauer aller zehn
// und Median einer kleinen Nebenanfrage: 1 Platz 24 s / 25 ms, 2 Plätze
// 14 s / 70 ms, 3 Plätze 13 s / 480 ms, ohne Tor 10 s / 4,9 s.
// =============================================================================

import { DienstFehler } from '@tcms/contract';

export interface TorGrenzen {
  /** Gleichzeitig laufende Anfragen je Prozess. */
  gleichzeitig: number;
  /** Höchstens so viele Anfragen warten; jede weitere wird sofort abgewiesen. */
  wartende: number;
  wartezeitMs: number;
}

export const TOR_GRENZEN: Readonly<TorGrenzen> = Object.freeze({
  gleichzeitig: 2,
  wartende: 8,
  // Warten und Lesen (rund 3 s) bleiben unter dem Zeitlimit der kanzleikonsole (10 s).
  wartezeitMs: 6_000,
});

/** `Retry-After` der Abweisung: Bis dahin sind die wartenden Anfragen bedient oder abgewiesen. */
export const TOR_ERNEUT_NACH_S = 6;

/** Kein Platz am Tor; `ursache` ist der feste Code für das Log. */
export class Ausgelastet extends DienstFehler {
  readonly ursache: 'TOR_VOLL' | 'TOR_WARTEZEIT';

  constructor(ursache: Ausgelastet['ursache']) {
    super(
      'ZEITLIMIT',
      'Der Dienst bearbeitet gerade viele umfangreiche Anfragen. Bitte in einigen Sekunden erneut versuchen.',
    );
    this.ursache = ursache;
  }
}

/** Lässt höchstens `gleichzeitig` Aufgaben zugleich laufen, die übrigen der Reihe nach. */
export class Tor {
  readonly #grenzen: TorGrenzen;
  #laufend = 0;
  /** In der Reihenfolge der Ankunft; der Aufruf übergibt den Platz. */
  readonly #wartende = new Set<() => void>();

  constructor(grenzen: TorGrenzen = TOR_GRENZEN) {
    this.#grenzen = grenzen;
  }

  /** Führt `fn` aus, sobald ein Platz frei ist; wirft `Ausgelastet` oder den Grund des Abbruchs. */
  async durch<T>(abbruch: AbortSignal, fn: () => Promise<T>): Promise<T> {
    abbruch.throwIfAborted();
    if (this.#laufend < this.#grenzen.gleichzeitig) this.#laufend++;
    else await this.#warte(abbruch);
    try {
      return await fn();
    } finally {
      // Der Platz geht unmittelbar an den Nächsten über.
      const [naechster] = this.#wartende;
      if (naechster) naechster();
      else this.#laufend--;
    }
  }

  #warte(abbruch: AbortSignal): Promise<void> {
    if (this.#wartende.size >= this.#grenzen.wartende) throw new Ausgelastet('TOR_VOLL');
    return new Promise((resolve, reject) => {
      const verlasse = () => {
        clearTimeout(frist);
        abbruch.removeEventListener('abort', abgebrochen);
        this.#wartende.delete(rein);
      };
      const rein = () => {
        verlasse();
        resolve();
      };
      const abgebrochen = () => {
        verlasse();
        reject(abbruch.reason);
      };
      const frist = setTimeout(() => {
        verlasse();
        reject(new Ausgelastet('TOR_WARTEZEIT'));
      }, this.#grenzen.wartezeitMs);
      abbruch.addEventListener('abort', abgebrochen);
      this.#wartende.add(rein);
    });
  }
}

'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Check, Send, Upload } from 'lucide-react';
import { meldeEreignis } from '@/server/actions/portal-ereignis';
import { FRUEHESTER_TAG } from '@tcms/contract/basis';
import { Icon } from '../icon';
import { Gesperrt } from '../feststellungen/dialog';
import { useDateiAblage } from '../ui/ablage';
import { useAktionsFormular } from '../ui/formular';
import { textLage } from '../ui/text';
import { ZaehlerFeld } from '../ui/textfeld';

export interface Kachel {
  code: string;
  label: string;
  icon: string;
  ton: 'brand' | 'violet' | 'amber' | 'red' | 'green';
}

/** Grenzen der Anlagen einer Meldung (vom Server, dieselben wie in der Action). */
export interface AnlagenGrenzen {
  anzahl: number;
  jeDateiBytes: number;
  /** Summe je Meldung, abgestimmt auf das Body-Limit der Server Actions. */
  zusammenBytes: number;
}

/** Beschreibung einer Meldung (Vertrag: 10 bis 4.000 Zeichen). */
const BESCHREIBUNG = { min: 10, max: 4000 };

const MB = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** Hinweis, wenn die Auswahl eine Grenze verletzt; sonst null. */
function anlagenHinweis(dateien: readonly File[], g: AnlagenGrenzen): string | null {
  if (dateien.length > g.anzahl) return `Bitte wählen Sie höchstens ${g.anzahl} Dateien.`;
  const zuGross = dateien.filter((f) => f.size > g.jeDateiBytes);
  if (zuGross.length)
    return `Größer als ${MB(g.jeDateiBytes)} MB: ${zuGross.map((f) => f.name).join(', ')}.`;
  if (dateien.reduce((s, f) => s + f.size, 0) > g.zusammenBytes)
    return `Die Anlagen sind zusammen größer als ${MB(g.zusammenBytes)} MB.`;
  return null;
}

/** P3: Kacheln je Ereignistyp, kurzes Formular, Absenden (Sie-Form). */
export function PortalEreignisFormular({
  kacheln,
  heuteIso,
  darf,
  sperrHinweis,
  grenzen,
}: {
  kacheln: Kachel[];
  heuteIso: string;
  darf: boolean;
  sperrHinweis: string | null;
  grenzen: AnlagenGrenzen;
}) {
  const { state, pending, formular } = useAktionsFormular(meldeEreignis);
  const [typ, setTyp] = useState<string | null>(null);
  const [titel, setTitel] = useState('');
  const [beschreibung, setBeschreibung] = useState('');
  const [datum, setDatum] = useState(heuteIso);
  const [dateien, setDateien] = useState<File[]>([]);
  const ablage = useDateiAblage(setDateien, !darf || pending);

  const artOk = !!typ;
  const detailsOk =
    textLage(titel, 5, 200).ok &&
    textLage(beschreibung, BESCHREIBUNG.min, BESCHREIBUNG.max).ok &&
    !!datum;
  const anlagenProblem = anlagenHinweis(dateien, grenzen);
  const bereit = artOk && detailsOk && !anlagenProblem;
  const gewaehlt = kacheln.find((k) => k.code === typ);

  return (
    <form {...formular} className="col" style={{ gap: 16 }}>
      <fieldset
        disabled={!darf || pending}
        title={darf ? undefined : (sperrHinweis ?? undefined)}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0, gap: 16 }}
        className="col"
      >
        <div className="card">
          <div className="card-header">
            <span className="card-title">1 · Art des Ereignisses</span>
            {gewaehlt ? <span className="badge-brand">{gewaehlt.label}</span> : null}
          </div>
          <div className="p-4">
            <div
              role="radiogroup"
              aria-label="Art des Ereignisses"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                gap: 12,
              }}
            >
              {kacheln.map((k) => {
                const aktiv = typ === k.code;
                return (
                  <label
                    key={k.code}
                    className="card p-3"
                    style={{
                      textAlign: 'center',
                      cursor: darf ? 'pointer' : 'not-allowed',
                      boxShadow: 'none',
                      ...(aktiv
                        ? {
                            borderColor: 'rgb(var(--brand-300))',
                            backgroundColor: 'var(--auswahl)',
                          }
                        : {}),
                    }}
                  >
                    <input
                      type="radio"
                      name="typ"
                      value={k.code}
                      checked={aktiv}
                      onChange={() => setTyp(k.code)}
                      className="sr-only"
                    />
                    <span
                      className={`icon-ring ${k.ton} mb-2`}
                      style={{ width: 32, height: 32, marginLeft: 'auto', marginRight: 'auto' }}
                    >
                      <Icon name={k.icon} />
                    </span>
                    <span
                      className={`text-xs ${aktiv ? 'font-b' : 'font-m'}`}
                      style={{
                        display: 'block',
                        ...(aktiv ? { color: 'var(--ton-blau)' } : {}),
                      }}
                    >
                      {k.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span className="card-title">2 · Details</span>
          </div>
          <div className="p-4 col">
            <div>
              <label className="label-sm" htmlFor="p3-datum">
                Datum (seit wann bzw. ab wann gilt die Änderung?)
              </label>
              <input
                id="p3-datum"
                type="date"
                name="datum"
                className="input"
                min={FRUEHESTER_TAG}
                style={{ width: 'auto' }}
                value={datum}
                onChange={(e) => setDatum(e.target.value)}
                required
              />
            </div>
            <div>
              <label className="label-sm" htmlFor="p3-titel">
                Bezeichnung
              </label>
              <input
                id="p3-titel"
                name="titel"
                className="input"
                placeholder="z. B. Outdoor-Kochbücher ab 11/2026"
                value={titel}
                onChange={(e) => setTitel(e.target.value)}
                required
                minLength={5}
                maxLength={200}
              />
            </div>
            <ZaehlerFeld
              id="p3-beschreibung"
              name="beschreibung"
              label="Beschreibung"
              labelClass="label-sm"
              placeholder="z. B. Wir verkaufen ab November zusätzlich Kochbücher über den eigenen Shop und Amazon …"
              wert={beschreibung}
              onChange={setBeschreibung}
              {...BESCHREIBUNG}
              hinweis="Was ändert sich? Ab wann? Schätzung der Größenordnung, wenn bekannt."
            />
            <div>
              <span className="label-sm">Anlagen (optional)</span>
              <label
                className="upload-zone"
                style={{
                  display: 'block',
                  cursor: darf ? 'pointer' : 'not-allowed',
                  ...ablage.stil,
                }}
                {...ablage.flaeche}
              >
                <input
                  ref={ablage.feld}
                  type="file"
                  name="anlagen"
                  multiple
                  className="sr-only"
                  accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.txt,.xlsx,.xls,.docx,.doc"
                  onChange={(e) => setDateien(Array.from(e.target.files ?? []))}
                />
                <span className="row-s" style={{ justifyContent: 'center' }}>
                  <Upload className="tx-icon-xs" aria-hidden /> Dateien hier ablegen oder{' '}
                  <span style={{ textDecoration: 'underline' }}>Datei auswählen</span>
                </span>
                <span className="hint" style={{ display: 'block' }}>
                  höchstens {grenzen.anzahl} Dateien, je bis {MB(grenzen.jeDateiBytes)} MB, zusammen
                  bis {MB(grenzen.zusammenBytes)} MB (PDF, Bild, CSV, Excel, Word)
                </span>
                {dateien.length ? (
                  <span className="text-xs text-secondary mt-2" style={{ display: 'block' }}>
                    {dateien.map((f) => f.name).join(' · ')}
                  </span>
                ) : null}
                {anlagenProblem ? (
                  <span
                    className="alert-error text-sm mt-2"
                    role="alert"
                    style={{ display: 'block' }}
                  >
                    {anlagenProblem}
                  </span>
                ) : null}
              </label>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span className="card-title">3 · Senden</span>
          </div>
          <div className="p-4 col">
            <div className="steps-mini" role="group" aria-label="Fortschritt">
              <div className={`st ${artOk ? 'done' : 'now'}`}>
                <span className="pt">
                  {artOk ? <Check className="tx-icon-xs" aria-hidden /> : '1'}
                </span>{' '}
                Art gewählt
              </div>
              <div className="st-line" />
              <div className={`st ${detailsOk ? 'done' : artOk ? 'now' : ''}`}>
                <span className="pt">
                  {detailsOk ? <Check className="tx-icon-xs" aria-hidden /> : '2'}
                </span>{' '}
                Details ausgefüllt
              </div>
              <div className="st-line" />
              <div className={`st ${bereit ? 'done' : ''}`}>
                <span className="pt">
                  {bereit ? <Check className="tx-icon-xs" aria-hidden /> : '3'}
                </span>{' '}
                Abgabe bereit
              </div>
            </div>
            <label className="row-s">
              <input type="checkbox" className="checkbox" name="zusage" value="1" />{' '}
              <span className="text-sm">
                Ich informiere die Kanzlei zeitnah, wenn sich an diesen Angaben etwas ändert.
              </span>
            </label>
            {state?.fehler ? (
              <div className="alert-error text-sm" role="alert">
                {state.fehler}
              </div>
            ) : null}
            <div className="form-actions">
              <Link href="/portal/tcms" className="btn-secondary">
                Abbrechen
              </Link>
              <Gesperrt
                grund={
                  !darf
                    ? sperrHinweis
                    : anlagenProblem
                      ? anlagenProblem
                      : !bereit
                        ? 'Bitte wählen Sie die Art und füllen Sie die Details aus.'
                        : null
                }
              >
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!darf || !bereit || pending}
                  aria-busy={pending}
                >
                  <Send className="tx-icon" aria-hidden />{' '}
                  {pending ? 'Wird gesendet …' : 'Ereignis melden'}
                </button>
              </Gesperrt>
            </div>
          </div>
        </div>
      </fieldset>
    </form>
  );
}

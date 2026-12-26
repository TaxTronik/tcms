'use client';

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { X } from 'lucide-react';
import { AktionsForm, SubmitButton, VerdeckteFelder, type Aktion } from './formular';
import { textLage, zaehlerText } from './text';
import { ZaehlerFeld } from './textfeld';

// =============================================================================
// Modale Ebenen (Befund 67): Drawer und Dialoge sind <dialog>-Elemente mit
// `showModal`. Der Browser stapelt sie, macht alles darunter unbedienbar, hält
// den Fokus darin, gibt ihn beim Schließen an den Auslöser zurück und schickt
// Escape nur an die oberste Ebene. Kein eigener Tastatur-Listener.
// =============================================================================

const FELD =
  'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)';

export function Ebene({
  onSchliessen,
  fokusAufFeld = false,
  children,
  ...aria
}: {
  onSchliessen: () => void;
  /** Fokus auf das erste Eingabefeld statt auf das erste bedienbare Element. */
  fokusAufFeld?: boolean;
  children: ReactNode;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    // `open` steht im Servermarkup, damit ein Deep-Link schon vor der Hydrierung sichtbar ist.
    d.removeAttribute('open');
    d.showModal();
    if (fokusAufFeld) d.querySelector<HTMLElement>(FELD)?.focus();
    return () => d.close();
  }, [fokusAufFeld]);
  return (
    <dialog
      ref={ref}
      open
      className="ebene"
      {...aria}
      onCancel={(e) => {
        // Auch ein abgebrochener Dateidialog meldet `cancel` und steigt bis hierher auf.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onSchliessen();
      }}
      onClose={(e) => {
        // Vom Browser geschlossen (wiederholtes Escape); nach `showModal` ist die Ebene wieder offen.
        if (e.target === e.currentTarget && !e.currentTarget.open) onSchliessen();
      }}
    >
      {children}
    </dialog>
  );
}

/** Schließt bei einem Klick auf den Hintergrund, nicht nach Textauswahl über den Rand hinaus. */
function useHintergrundKlick(schliessen: () => void) {
  const begonnen = useRef(false);
  return {
    onMouseDown: (e: MouseEvent) => {
      begonnen.current = e.target === e.currentTarget;
    },
    onClick: (e: MouseEvent) => {
      if (begonnen.current && e.target === e.currentTarget) schliessen();
      begonnen.current = false;
    },
  };
}

function SchliessenKnopf({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="modal-close-icon" aria-label="Schließen" onClick={onClick}>
      <X className="tx-icon" aria-hidden />
    </button>
  );
}

/**
 * Dialogkarte. Hängt per Portal am <body>, damit der Auslöser auch innerhalb
 * eines anderen Formulars stehen darf; nur rendern, solange sie offen ist – so
 * verfallen Eingaben mit dem Schließen (Befund 55).
 */
export function Modal({
  titel,
  hinweis,
  breite,
  onSchliessen,
  children,
}: {
  titel: string;
  hinweis?: ReactNode;
  breite?: number;
  onSchliessen: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const hintergrund = useHintergrundKlick(onSchliessen);
  return createPortal(
    <Ebene
      onSchliessen={onSchliessen}
      fokusAufFeld
      aria-labelledby={`${id}-titel`}
      aria-describedby={hinweis ? `${id}-hinweis` : undefined}
    >
      <div className="modal-backdrop-m" {...hintergrund}>
        <div
          className="modal-card"
          style={breite ? { width: `min(${breite}px, 100%)` } : undefined}
        >
          <div className="drawer-head">
            <div className="grow">
              <div className="card-title" id={`${id}-titel`}>
                {titel}
              </div>
              {hinweis ? (
                <div className="text-xs text-muted mt-1" id={`${id}-hinweis`}>
                  {hinweis}
                </div>
              ) : null}
            </div>
            <SchliessenKnopf onClick={onSchliessen} />
          </div>
          {children}
        </div>
      </div>
    </Ebene>,
    document.body,
  );
}

/**
 * Dialog mit einem Formular für eine Server Action, optional mit
 * Begründungspflicht. Gemeinsamer Inhalt von `BegruendungsDialog` und
 * `FormDialog`; der Text liegt hier und verfällt mit dem Schließen.
 */
export function DialogFormular({
  titel,
  hinweis,
  breite,
  action,
  felder,
  bestaetigen,
  bestaetigenClass,
  begruendung,
  onSchliessen,
  children,
}: {
  titel: string;
  hinweis?: ReactNode;
  breite?: number;
  action: Aktion;
  /** Verdeckte Felder; es gilt der Stand beim Öffnen. */
  felder?: Record<string, string>;
  bestaetigen: ReactNode;
  bestaetigenClass?: string;
  begruendung?: { min: number; max: number; hinweis: string };
  onSchliessen: () => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState('');
  // Verdeckte Felder wie beim Öffnen: Ein später geladener Stand gehört nicht zu diesen Eingaben (TS-05).
  const [verdeckt] = useState(felder);
  const lage = begruendung ? textLage(text, begruendung.min, begruendung.max) : null;
  const sperre =
    begruendung && lage && !lage.ok
      ? `Begründung: ${zaehlerText(lage, begruendung.min, begruendung.max)}`
      : undefined;
  return (
    <Modal titel={titel} hinweis={hinweis} breite={breite} onSchliessen={onSchliessen}>
      <AktionsForm action={action} className="p-4 col" onErfolg={onSchliessen}>
        <VerdeckteFelder felder={verdeckt ?? {}} />
        {children}
        {begruendung ? (
          <ZaehlerFeld
            name="begruendung"
            label="Begründung"
            wert={text}
            onChange={setText}
            min={begruendung.min}
            max={begruendung.max}
            hinweis={begruendung.hinweis}
          />
        ) : null}
        <div className="form-actions">
          <button type="button" className="btn-secondary" onClick={onSchliessen}>
            Abbrechen
          </button>
          <SubmitButton className={bestaetigenClass} disabled={!!sperre} title={sperre}>
            {bestaetigen}
          </SubmitButton>
        </div>
      </AktionsForm>
    </Modal>
  );
}

/** Detail-Drawer (Konzept 3.4.2), über Query-Parameter deeplinkbar. */
export function DetailDrawer({
  param,
  titel,
  kopf,
  children,
}: {
  param: string;
  titel: string;
  kopf: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [schliesst, starte] = useTransition();
  const schliessen = () => {
    if (schliesst) return;
    const p = new URLSearchParams(params.toString());
    p.delete(param);
    const q = p.toString();
    starte(() => router.push(q ? `${pathname}?${q}` : pathname, { scroll: false }));
  };
  return (
    <Ebene onSchliessen={schliessen} aria-label={titel}>
      <div className="drawer-backdrop" onClick={schliessen} />
      <div className="drawer-panel">
        <div className="drawer-head">
          <div className="grow">{kopf}</div>
          <SchliessenKnopf onClick={schliessen} />
        </div>
        <div className="drawer-body">{children}</div>
      </div>
    </Ebene>
  );
}

'use client';

import {
  createContext,
  Fragment,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useFormStatus } from 'react-dom';
import type { Ergebnis } from '@/server/ergebnis';

// =============================================================================
// Formulare mit Server Actions: der eine Weg, ein Formular mit `Ergebnis`
// abzusenden (Befunde 32, 34, 35).
//
// React 19 setzt ein Formular mit `action={…}` nach jeder Action zurück, auch
// nach einer Ablehnung. Unkontrollierte Felder verlören ihre Eingabe,
// Dateifelder ihre Datei, und kontrollierte Auswahlfelder zeigten etwas anderes
// als ihr Zustand. `useAktionsFormular` sendet deshalb selbst ab
// (`preventDefault` und Transition): Eingaben bleiben nach einer Ablehnung
// stehen, geleert wird gezielt nach einem Erfolg (`erfolge`, `onErfolg`).
// `action` bleibt am Formular, damit ein Absenden vor der Hydrierung weiter die
// Server Action erreicht; `useFormStatus` meldet auch hier „läuft“.
// =============================================================================

export type Aktion = (prev: Ergebnis, formData: FormData) => Promise<Ergebnis>;

/** Der Teil des Absende-Ereignisses, den `sendeFormular` braucht. */
export interface AbsendeEreignis {
  target: unknown;
  currentTarget: unknown;
  nativeEvent: unknown;
  preventDefault: () => void;
}

/**
 * Sendet ein Formular ab, ohne es zurückzusetzen. Ein Dialog hängt per Portal am
 * <body>, sein Ereignis steigt im React-Baum aber zum umgebenden Formular auf –
 * das darf nicht mitsenden. Läuft schon eine Übermittlung, geschieht nichts
 * (Doppelklick, zweites Enter).
 */
export function sendeFormular(
  e: AbsendeEreignis,
  o: {
    laeuft: { current: boolean };
    /** Rückfrage vor dem Absenden; `false` bricht ab. */
    vorher?: () => boolean;
    senden: (absender: HTMLElement | null) => void;
  },
): void {
  if (e.target !== e.currentTarget) return;
  e.preventDefault();
  if (o.laeuft.current) return;
  if (o.vorher && !o.vorher()) return;
  o.laeuft.current = true;
  o.senden((e.nativeEvent as { submitter?: HTMLElement | null }).submitter ?? null);
}

export function useAktionsFormular(
  action: Aktion,
  { onErfolg, vorher }: { onErfolg?: () => void; vorher?: () => boolean } = {},
) {
  const [state, formAction, pending] = useActionState<Ergebnis, FormData>(action, null);
  const laeuft = useRef(false);
  useEffect(() => {
    if (!pending) laeuft.current = false;
  }, [pending]);

  // Erfolge zählen: Jede Antwort ist ein eigenes Objekt, auch bei gleichem Text.
  const [gesehen, setGesehen] = useState({ state, erfolge: 0 });
  if (gesehen.state !== state)
    setGesehen({ state, erfolge: gesehen.erfolge + (state?.ok ? 1 : 0) });

  const beiErfolg = useEffectEvent(() => onErfolg?.());
  useEffect(() => {
    if (state?.ok) beiErfolg();
  }, [state]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    const formular = e.currentTarget;
    sendeFormular(e, {
      laeuft,
      vorher,
      senden: (absender) => {
        const fd = new FormData(formular, absender);
        startTransition(() => formAction(fd));
      },
    });
  };
  return {
    state,
    pending,
    /** Zahl der Erfolge; als `key` am Inhalt leert er die Felder gezielt. */
    erfolge: gesehen.erfolge,
    /**
     * Eigenschaften des <form>. `autoComplete="off"`: Beim Neuladen setzte der
     * Browser sonst den alten Text in die Felder des neu geladenen Stands.
     */
    formular: { action: formAction, onSubmit, autoComplete: 'off' as const },
  };
}

export function SubmitButton({
  children,
  className = 'btn-primary',
  disabled,
  title,
  name,
  value,
  unsichtbar,
}: {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  title?: string;
  name?: string;
  value?: string;
  /** Nur Ziel der Eingabetaste, für Tab-Reihenfolge und Vorleseprogramme nicht vorhanden. */
  unsichtbar?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      disabled={disabled || pending}
      title={title}
      name={name}
      value={value}
      aria-busy={pending}
      aria-hidden={unsichtbar}
      tabIndex={unsichtbar ? -1 : undefined}
    >
      {children}
    </button>
  );
}

/** Verdeckte Felder eines Formulars (Objekt, Mandant, gesehener Stand …). */
export function VerdeckteFelder({ felder }: { felder: Record<string, string> }) {
  return Object.entries(felder).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
}

/** Zustand des umgebenden `AktionsForm` für `GeladenerStand`. */
const Eingaben = createContext({
  /** Hat die Person seit dem letzten Erfolg etwas eingegeben? */
  vorhanden: false,
  /** Eingaben und Meldung gelten nicht mehr. */
  verwerfen: () => {},
});

export function AktionsForm({
  action,
  children,
  className,
  style,
  onErfolg,
  encType,
}: {
  action: Aktion;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  onErfolg?: () => void;
  encType?: 'multipart/form-data';
}) {
  const { state, erfolge, formular } = useAktionsFormular(action, { onErfolg });
  const [eingegebenBei, setEingegebenBei] = useState<number | null>(null);
  const [erledigt, setErledigt] = useState<Ergebnis>(null);
  const meldung = state === erledigt ? null : state;
  return (
    <form
      {...formular}
      className={className}
      style={style}
      encType={encType}
      onChange={(e) => {
        // Nur eigene Felder, nicht die eines Dialogs im React-Baum darunter.
        if ((e.target as unknown as HTMLInputElement).form === e.currentTarget)
          setEingegebenBei(erfolge);
      }}
    >
      {/* Nach einem Erfolg entstehen die Felder neu, mit den Werten der neu geladenen Seite. */}
      <Eingaben
        value={{
          vorhanden: eingegebenBei === erfolge,
          verwerfen: () => {
            setEingegebenBei(null);
            setErledigt(state);
          },
        }}
      >
        <Fragment key={erfolge}>{children}</Fragment>
      </Eingaben>
      {meldung?.fehler ? (
        <div className="alert-error mt-3 text-sm" role="alert">
          {meldung.fehler}
        </div>
      ) : null}
      {meldung?.ok ? (
        <div className="alert-success mt-3 text-sm" role="status">
          {meldung.ok}
        </div>
      ) : null}
    </form>
  );
}

/** Was geschieht mit den Feldern, wenn die Seite einen neuen Stand geladen hat? */
export function standFolge(
  gehalten: string,
  geladen: string,
  eingegeben: boolean,
): 'gleich' | 'uebernehmen' | 'halten' {
  if (gehalten === geladen) return 'gleich';
  return eingegeben ? 'halten' : 'uebernehmen';
}

/**
 * Felder und Merkmal des gesehenen Stands (`bisher`, `standId` …) gehören
 * zusammen (TS-05). Lädt die Seite während der Eingabe einen neuen Stand nach,
 * bleiben Text und altes Merkmal stehen, der Dienst antwortet mit einem
 * Konflikt, und ein Hinweis bietet den neuen Stand an. Ohne Eingaben folgen
 * beide dem neuen Stand. Gehört in ein `AktionsForm`; `children` sind
 * unkontrollierte Felder samt verstecktem Merkmal. Felder, deren Wert der
 * Aufrufer hält, leert er in `onLaden`.
 */
export function GeladenerStand({
  stand,
  onLaden,
  children,
}: {
  stand: string;
  /** Die Person lädt den neuen Stand: Eingaben zum vorherigen verwerfen. */
  onLaden?: () => void;
  children: ReactNode;
}) {
  const eingaben = useContext(Eingaben);
  const [gehalten, setGehalten] = useState({ stand, children });
  const folge = standFolge(gehalten.stand, stand, eingaben.vorhanden);
  if (folge === 'uebernehmen' || (folge === 'gleich' && gehalten.children !== children))
    setGehalten({ stand, children });
  return (
    <>
      {folge === 'halten' ? (
        <div className="alert-warning text-sm" role="status">
          Inzwischen gibt es einen neuen Stand. Die Eingaben hier beruhen auf dem vorherigen und
          lassen sich nicht mehr speichern. Bei Bedarf Text kopieren, dann{' '}
          <button
            type="button"
            className="btn-secondary btn-tiny"
            onClick={() => {
              setGehalten({ stand, children });
              eingaben.verwerfen();
              onLaden?.();
            }}
          >
            neuen Stand laden
          </button>
        </div>
      ) : null}
      <Fragment key={gehalten.stand}>{gehalten.children}</Fragment>
    </>
  );
}

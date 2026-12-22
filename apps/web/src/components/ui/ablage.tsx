'use client';

import { useRef, useState, type CSSProperties, type DragEvent } from 'react';

// =============================================================================
// Ablagefläche eines Dateifelds (Befund 59): Ohne eigene Behandlung öffnet der
// Browser eine abgelegte Datei und verlässt das Formular. Die Dateien landen im
// Dateifeld selbst, damit sie wie ausgewählte übermittelt werden.
// =============================================================================

/** Der Teil des Ablege-Ereignisses, den `uebernimmDateien` braucht. */
export interface AblageEreignis {
  preventDefault: () => void;
  dataTransfer: { files: FileList };
}

/** Übernimmt abgelegte Dateien ins Feld; gesperrt oder ohne Dateien geschieht nichts. */
export function uebernimmDateien(
  e: AblageEreignis,
  feld: { files: FileList | null } | null,
  gesperrt: boolean,
): File[] | null {
  // Auch gesperrt nie der Vorgabe des Browsers überlassen: Sie verließe die Seite.
  e.preventDefault();
  if (gesperrt || !feld || e.dataTransfer.files.length === 0) return null;
  feld.files = e.dataTransfer.files;
  return Array.from(e.dataTransfer.files);
}

export function useDateiAblage(onDateien: (dateien: File[]) => void, gesperrt = false) {
  const feld = useRef<HTMLInputElement>(null);
  const [ziehen, setZiehen] = useState(false);
  const stil: CSSProperties | undefined = ziehen
    ? { borderColor: 'rgb(var(--brand-500))', background: 'rgb(var(--brand-50))' }
    : undefined;
  return {
    /** Referenz des Dateifelds. */
    feld,
    /** Hervorhebung der Fläche, solange Dateien darüber schweben. */
    stil,
    /** Ereignisse der Ablagefläche. */
    flaeche: {
      onDragOver: (e: DragEvent) => {
        e.preventDefault();
        if (gesperrt) e.dataTransfer.dropEffect = 'none';
        else setZiehen(true);
      },
      onDragLeave: (e: DragEvent) => {
        // Der Wechsel auf ein Element innerhalb der Fläche ist kein Verlassen.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZiehen(false);
      },
      onDrop: (e: DragEvent) => {
        setZiehen(false);
        const dateien = uebernimmDateien(e, feld.current, gesperrt);
        if (dateien) onDateien(dateien);
      },
    },
  };
}

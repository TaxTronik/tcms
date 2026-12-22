/** Setzt die gespeicherte Darstellung (sonst die des Systems) vor dem ersten Paint (kein Flackern). */
export const DARSTELLUNG_SKRIPT = `try{var t=localStorage.getItem('tcms-theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}`;

/** Führt das Skript erneut aus, nachdem React das Dokument im Browser neu aufgebaut hat. */
export function stelleDarstellungHer(dokument: Document): void {
  const skript = dokument.createElement('script');
  skript.textContent = DARSTELLUNG_SKRIPT;
  dokument.head.append(skript);
  skript.remove();
}

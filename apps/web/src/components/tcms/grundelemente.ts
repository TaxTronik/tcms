import type { IconName } from '@/components/icon';

/** Symbol je Grundelement (`ctx.grundelemente`). */
const SYMBOLE: Record<string, IconName> = {
  kultur: 'Landmark',
  ziele: 'Flag',
  risiken: 'TriangleAlert',
  programm: 'SquareCheckBig',
  organisation: 'Users',
  kommunikation: 'MessagesSquare',
  ueberwachung: 'Route',
};

export const grundelementSymbol = (key: string): IconName => SYMBOLE[key] ?? 'Circle';

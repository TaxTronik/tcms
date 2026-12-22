/** Name ohne vorangestellte Berufsbezeichnung: „StB Dr. Anna Muster" → „Dr. Anna Muster". */
export const ohneTitel = (name: string): string => name.replace(/^StB\s+/, '');

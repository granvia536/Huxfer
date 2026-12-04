import { getDocumentProxy } from 'unpdf';
import type {
  BankAccount,
  CategoryDefinition,
  MerchantRule,
} from '../src/types/ledger.ts';
import type { ParsedStatementResult } from './gemini.ts';

interface TextToken {
  str: string;
  x: number;
  endX: number;
  y: number;
  height: number;
}

interface TextRow {
  page: number;
  y: number;
  height: number;
  tokens: TextToken[];
  text: string;
}

interface ColumnLayout {
  debitX?: number;
  creditX?: number;
  amountX?: number;
  balanceX?: number;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1, ene: 1, enero: 1, gen: 1, gener: 1,
  feb: 2, february: 2, febrero: 2, febrer: 2,
  mar: 3, march: 3, marzo: 3, marc: 3,
  apr: 4, april: 4, abr: 4, abril: 4,
  may: 5, mayo: 5, maig: 5,
  jun: 6, june: 6, junio: 6, juny: 6,
  jul: 7, july: 7, julio: 7, juliol: 7,
  aug: 8, august: 8, ago: 8, agosto: 8, agost: 8,
  sep: 9, sept: 9, september: 9, septiembre: 9, setembre: 9, set: 9,
  oct: 10, october: 10, octubre: 10,
  nov: 11, november: 11, noviembre: 11,
  dec: 12, december: 12, dic: 12, diciembre: 12, des: 12, desembre: 12,
};

function cleanSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function toIsoDate(year: number, month: number, day: number): string | null {
  const fullYear = year < 100 ? 2000 + year : year;
  if (!isValidDateParts(fullYear, month, day)) return null;
  return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export async function extractStructuredPdfRows(
  pdfBuffer: Buffer
): Promise<{ rows: TextRow[]; fullText: string } | null> {
  try {
    const doc = await getDocumentProxy(new Uint8Array(pdfBuffer));
    const allRows: TextRow[] = [];

    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const tokens: TextToken[] = [];

      for (const item of content.items) {
        if (!item || typeof item !== 'object' || !('str' in item)) continue;
        const textItem = item as {
          str: string;
          transform?: number[];
          width?: number;
          height?: number;
        };
        const rawStr = String(textItem.str ?? '');
        if (!rawStr.trim()) continue;
        const tr = Array.isArray(textItem.transform)
          ? textItem.transform
          : [1, 0, 0, 1, 0, 0];
        const x = Number(tr[4]) || 0;
        const y = Number(tr[5]) || 0;
        const width = Math.max(0, Number(textItem.width) || rawStr.length * 4);
        const height = Math.max(6, Math.abs(Number(textItem.height) || Number(tr[3]) || 10));
        tokens.push({
          str: rawStr,
          x,
          endX: x + width,
          y,
          height,
        });
      }

      // Group tokens into horizontal rows by Y coordinate
      tokens.sort((a, b) => b.y - a.y || a.x - b.x);
      const pageRows: TextRow[] = [];
      for (const tok of tokens) {
        const yTol = Math.max(3, tok.height * 0.42);
        const existing = pageRows.find((r) => Math.abs(r.y - tok.y) <= yTol);
        if (existing) {
          existing.tokens.push(tok);
        } else {
          pageRows.push({
            page: pageNum,
            y: tok.y,
            height: tok.height,
            tokens: [tok],
            text: '',
          });
        }
      }

      pageRows.sort((a, b) => b.y - a.y);
      for (const row of pageRows) {
        row.tokens.sort((a, b) => a.x - b.x);
        let assembled = '';
        let prevEnd = -1;
        for (const tok of row.tokens) {
          if (assembled.length > 0 && tok.x - prevEnd > 2.2) {
            assembled += ' ';
          }
          assembled += tok.str;
          prevEnd = Math.max(prevEnd, tok.endX);
        }
        row.text = cleanSpaces(assembled);
        if (row.text) {
          allRows.push(row);
        }
      }
    }

    const fullText = allRows.map((r) => r.text).join('\n');
    const alphaNum = (fullText.match(/[A-Za-z0-9]/g) ?? []).length;
    const digits = (fullText.match(/\d/g) ?? []).length;
    if (fullText.length < 40 || alphaNum < 25 || digits < 6) {
      return null;
    }

    return { rows: allRows, fullText };
  } catch {
    return null;
  }
}

function detectDateOrder(fullText: string, currency: string): 'DMY' | 'MDY' {
  let dmyEvidence = 0;
  let mdyEvidence = 0;

  const numericDates = fullText.matchAll(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/g);
  for (const m of numericDates) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    if (first > 12 && second <= 12) dmyEvidence += 3;
    if (second > 12 && first <= 12) mdyEvidence += 3;
  }

  if (dmyEvidence > mdyEvidence) return 'DMY';
  if (mdyEvidence > dmyEvidence) return 'MDY';

  const lower = fullText.toLowerCase();
  if (
    currency === 'EUR' ||
    currency === 'GBP' ||
    /\b(fecha|concepto|importe|saldo|movimientos|tarjeta|cuenta|recibo|pago movil|pago móvil|iban|bizum|abono|cargo)\b/i.test(
      lower
    )
  ) {
    return 'DMY';
  }
  return 'MDY';
}

function detectCurrency(fullText: string): string {
  if (/€|\bEUR\b/i.test(fullText)) return 'EUR';
  if (/£|\bGBP\b/i.test(fullText)) return 'GBP';
  if (/\$\s*\d|\bUSD\b/i.test(fullText)) return 'USD';
  if (/\bCHF\b/i.test(fullText)) return 'CHF';
  if (/\bCAD\b/i.test(fullText)) return 'CAD';
  if (/\bMXN\b/i.test(fullText)) return 'MXN';
  if (/\bCOP\b/i.test(fullText)) return 'COP';
  return 'EUR';
}

function detectReferenceYear(fullText: string, overrideMonth?: string): number {
  if (overrideMonth && /^\d{4}-\d{2}$/.test(overrideMonth)) {
    return Number(overrideMonth.slice(0, 4));
  }
  const yearMatches = fullText.match(/\b(20[12]\d)\b/g);
  if (yearMatches && yearMatches.length > 0) {
    const counts = new Map<number, number>();
    for (const yStr of yearMatches) {
      const y = Number(yStr);
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
  }
  return new Date().getFullYear();
}

function parseDateFromTextStart(
  text: string,
  dateOrder: 'DMY' | 'MDY',
  refYear: number
): { isoDate: string; matchLength: number } | null {
  // 1. YYYY-MM-DD or YYYY/MM/DD
  let m = text.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})\b/);
  if (m) {
    const iso = toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) return { isoDate: iso, matchLength: m[0].length };
  }

  // 2. DD/MM/YYYY or MM/DD/YYYY (or 2-digit year)
  m = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    let iso: string | null = null;
    if (dateOrder === 'DMY') {
      iso = toIsoDate(y, b, a) ?? toIsoDate(y, a, b);
    } else {
      iso = toIsoDate(y, a, b) ?? toIsoDate(y, b, a);
    }
    if (iso) return { isoDate: iso, matchLength: m[0].length };
  }

  // 3. DD MMM YYYY or DD de MMM de YYYY (e.g. "26 Nov 2026" or "26 nov 26")
  m = text.match(
    /^(\d{1,2})\s+(?:de\s+)?([A-Za-zÀ-ÿ.]{3,12})(?:\s+(?:de\s+)?(\d{2,4}))?\b/i
  );
  if (m) {
    const day = Number(m[1]);
    const monthKey = m[2].replace(/\./g, '').toLowerCase();
    const month = MONTH_NAME_MAP[monthKey];
    const year = m[3] ? Number(m[3]) : refYear;
    if (month) {
      const iso = toIsoDate(year, month, day);
      if (iso) return { isoDate: iso, matchLength: m[0].length };
    }
  }

  // 4. MMM DD, YYYY or MMM DD (e.g. "Nov 26, 2026" or "Nov 26")
  m = text.match(/^([A-Za-zÀ-ÿ.]{3,12})\s+(\d{1,2})(?:[,\s]+(\d{2,4}))?\b/i);
  if (m) {
    const monthKey = m[1].replace(/\./g, '').toLowerCase();
    const month = MONTH_NAME_MAP[monthKey];
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : refYear;
    if (month) {
      const iso = toIsoDate(year, month, day);
      if (iso) return { isoDate: iso, matchLength: m[0].length };
    }
  }

  // 5. Short DD/MM without year
  m = text.match(/^(\d{1,2})[\/.-](\d{1,2})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const iso =
      dateOrder === 'DMY'
        ? toIsoDate(refYear, b, a) ?? toIsoDate(refYear, a, b)
        : toIsoDate(refYear, a, b) ?? toIsoDate(refYear, b, a);
    if (iso) return { isoDate: iso, matchLength: m[0].length };
  }

  return null;
}

interface ParsedAmountToken {
  raw: string;
  value: number; // signed value
  absValue: number;
  explicitSign: '+' | '-' | null;
  x: number;
  endX: number;
}

function parseNumericAmount(rawNum: string): number | null {
  let s = rawNum
    .replace(/[€$£]/g, '')
    .replace(/\b(EUR|USD|GBP|CHF|CAD|MXN|COP)\b/gi, '')
    .replace(/\s+/g, '')
    .trim();

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s.endsWith('-')) {
    negative = true;
    s = s.slice(0, -1);
  } else if (s.endsWith('+')) {
    s = s.slice(0, -1);
  }

  // Must end with 2 decimal digits
  if (!/[.,]\d{2}$/.test(s)) return null;

  const sep = s[s.length - 3];
  const intPart = s.slice(0, -3).replace(/[.,]/g, '');
  const decPart = s.slice(-2);
  if (!/^\d+$/.test(intPart) || !/^\d{2}$/.test(decPart)) return null;

  const num = Number(`${intPart}.${decPart}`);
  if (!Number.isFinite(num) || num <= 0 || num > 10_000_000) return null;
  void sep;
  return negative ? -num : num;
}

const AMOUNT_REGEX =
  /(?:[+-]\s*)?(?:[€$£]\s*)?\(?(?<![\d.,])\d{1,3}(?:[.,]\d{3})*[.,]\d{2}(?!\d)\)?(?:\s*[+-])?(?:\s*(?:[€$£]|EUR|USD|GBP|CHF|CAD|MXN|COP))?|(?:[+-]\s*)?(?:[€$£]\s*)?\(?(?<![\d.,])\d+[.,]\d{2}(?!\d)\)?(?:\s*[+-])?(?:\s*(?:[€$£]|EUR|USD|GBP|CHF|CAD|MXN|COP))?/gi;

function extractRowAmounts(row: TextRow): ParsedAmountToken[] {
  const results: ParsedAmountToken[] = [];
  // Scan token-by-token and also adjacent joined tokens (e.g., "-" + "183,86" + "€")
  for (let i = 0; i < row.tokens.length; i++) {
    const tok = row.tokens[i];
    const tStr = tok.str.trim();
    if (!tStr) continue;

    // Look back 1 token if it's a standalone sign or currency symbol
    let candidate = tStr;
    let startX = tok.x;
    const prev = i > 0 ? row.tokens[i - 1] : null;
    if (
      prev &&
      tok.x - prev.endX < 18 &&
      /^[+-€$£]+$/.test(prev.str.trim())
    ) {
      candidate = `${prev.str.trim()} ${tStr}`;
      startX = prev.x;
    }

    // Look ahead 1 token if it's a trailing sign or currency symbol
    let endX = tok.endX;
    const next = i + 1 < row.tokens.length ? row.tokens[i + 1] : null;
    if (
      next &&
      next.x - tok.endX < 18 &&
      /^(?:[+-]|€|\$|£|EUR|USD|GBP)$/i.test(next.str.trim())
    ) {
      candidate = `${candidate} ${next.str.trim()}`;
      endX = next.endX;
    }

    // Ignore 3-part dot-separated dates such as 01.12.2026 or 26.11.26 (but allow 2-decimal amounts like 10.00 or 2.10)
    if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(tStr)) {
      continue;
    }
    // Skip leading DD.MM date token at the far-left of a row (e.g. "26.11 Star...")
    if (i === 0 && tok.x < 150 && /^\d{1,2}\.\d{2}$/.test(tStr) && Number(tStr.split('.')[1]) <= 12) {
      continue;
    }

    const matches = candidate.match(AMOUNT_REGEX);
    if (!matches) continue;

    // If token itself is pure or nearly pure monetary amount
    for (const m of matches) {
      const trimmedM = m.trim();
      // Skip if this looks like an embedded date inside text
      if (/^\d{1,2}\.\d{2}$/.test(trimmedM) && Number(trimmedM) <= 31 && candidate === tStr && !/[€$£+-]/.test(candidate)) {
        // Could still be an amount like 10.00 or 2.10 if it's on the right half of page!
      }
      const val = parseNumericAmount(trimmedM);
      if (val === null) continue;
      const explicitSign: '+' | '-' | null =
        val < 0 ? '-' : trimmedM.includes('+') ? '+' : null;

      // Avoid duplicates from adjacent sign lookahead
      const last = results[results.length - 1];
      if (last && Math.abs(last.x - startX) < 12 && Math.abs(last.absValue - Math.abs(val)) < 0.001) {
        if (explicitSign && !last.explicitSign) {
          last.value = val;
          last.explicitSign = explicitSign;
        }
        continue;
      }

      results.push({
        raw: trimmedM,
        value: val,
        absValue: Math.round(Math.abs(val) * 100) / 100,
        explicitSign,
        x: startX,
        endX,
      });
    }
  }

  return results;
}

function detectColumnLayout(rows: TextRow[]): ColumnLayout {
  const layout: ColumnLayout = {};
  for (const row of rows.slice(0, 45)) {
    const lower = row.text.toLowerCase();
    if (
      !/(fecha|date|concepto|description|importe|amount|saldo|balance|cargo|abono|debit|credit)/i.test(
        lower
      )
    ) {
      continue;
    }
    for (const tok of row.tokens) {
      const t = tok.str.toLowerCase().trim();
      if (/^(saldo|balance)$/.test(t) && layout.balanceX === undefined) {
        layout.balanceX = tok.x;
      } else if (/^(cargo|cargos|debe|debit|debits|gasto|out)$/.test(t) && layout.debitX === undefined) {
        layout.debitX = tok.x;
      } else if (/^(abono|abonos|haber|credit|credits|ingreso|in)$/.test(t) && layout.creditX === undefined) {
        layout.creditX = tok.x;
      } else if (/^(importe|amount|valor|total)$/.test(t) && layout.amountX === undefined) {
        layout.amountX = tok.x;
      }
    }
  }
  return layout;
}

function isIgnorableHeaderOrFooter(text: string): boolean {
  const lower = text.toLowerCase().trim();
  if (lower.length < 3) return true;
  return (
    /^(página|pagina|page)\s+\d+/i.test(lower) ||
    /\b(saldo anterior|saldo inicial|saldo final|saldo disponible|opening balance|previous balance|closing balance|available balance|starting balance|ending balance|total cargos|total abonos|total debits|total credits|summary of|resumen de)\b/i.test(
      lower
    ) ||
    /^(fecha|date)\b.*\b(concepto|description|importe|amount|saldo|balance)\b/i.test(
      lower
    )
  );
}

export function cleanMerchantName(rawDesc: string): string {
  let s = cleanSpaces(rawDesc);

  // Strip common bank transaction prefixes (Spanish & English)
  const prefixes = [
    /^compra\s+internet\s+(?:no\s+euro\s+)?/i,
    /^compra\s+pa[ií]ses\s+ume\s+/i,
    /^compra\s+(?:no\s+euro|extranjero)\s+/i,
    /^pago\s+m[oó]vil\s+(?:en\s+)?/i,
    /^compra\s+(?:con\s+)?tarjeta\s+(?:en\s+|n[º°o]?\s*\d+\s+)?/i,
    /^compra\s+en\s+/i,
    /^pago\s+con\s+tarjeta\s+(?:en\s+)?/i,
    /^pago\s+en\s+/i,
    /^recibo\s+(?:domiciliado\s+)?(?:de\s+)?/i,
    /^domiciliaci[oó]n\s+(?:de\s+)?/i,
    /^adeudo\s+(?:sepa\s+)?(?:de\s+)?/i,
    /^transferencia\s+(?:sepa\s+)?(?:a\s+favor\s+de\s+|de\s+|a\s+)?/i,
    /^transf\.?\s+(?:a\s+|de\s+)?/i,
    /^bizum\s+(?:enviado\s+a\s+|recibido\s+de\s+|a\s+|de\s+)?/i,
    /^pos\s+deb(?:it)?\s+\d*\s*/i,
    /^card\s+purchase\s+(?:at\s+)?/i,
    /^debit\s+card\s+(?:purchase\s+)?/i,
    /^visa\s+(?:purchase\s+)?/i,
    /^mastercard\s+(?:purchase\s+)?/i,
  ];

  for (const rx of prefixes) {
    s = s.replace(rx, '');
  }

  // Strip embedded exchange rate / receipt number / mandate / value date / card suffix / concepto notes
  s = s.replace(/\s+n[º°o.]?\s*recibo\b.*$/i, '');
  s = s.replace(/\s+ref\.?\s*mandato\b.*$/i, '');
  s = s.replace(/\s+value\s+date\s*:.*$/i, '');
  s = s.replace(/\s+fecha\s+valor\s*:.*$/i, '');
  s = s.replace(/\s+T\.?\s*CAMBIO\s*:.*$/i, '');
  s = s.replace(/\s+IMPORTE\s+EN\s+DIVISA\b.*$/i, '');
  s = s.replace(/\s*,\s*Concepto\s*:.*$/i, '');
  s = s.replace(/\s*,?\s*Tarj\.?\s*:?\s*[*•x\d]+.*$/i, '');
  s = s.replace(/\s+\*{2,}\d{4,}.*$/g, '');
  s = s.replace(/,\s*(?:S\.?A\.?|S\.?L\.?|S\.?A\.?U\.?|Barcelona|Madrid|Valencia|Sevilla|Spain|Espa[nñ]a|ES)\b.*$/i, '');
  s = s.replace(/,\s*[^,]+\s+ES\b.*$/i, '');
  s = s.replace(/\s+(?:S\.?A\.?|S\.?L\.?|S\.?A\.?U\.?)\s*$/i, '');
  s = s.replace(/\s+\d{6,}$/g, '');

  // Clean common gateway/marketplace codes (e.g. WWW.AMAZON*BI2K207C4 -> Amazon)
  if (/^(?:www\.)?amazon(?:\.[a-z.]+)?\b/i.test(s)) {
    return 'Amazon';
  }
  if (/^google\s*\*\s*google\s+play\b/i.test(s)) {
    return 'Google Play';
  }
  if (/^(?:www\.)?[a-z0-9-]+\.[a-z]{2,}\*[a-z0-9]+$/i.test(s)) {
    s = s.replace(/^www\./i, '').replace(/\*[a-z0-9]+$/i, '');
  } else {
    s = s.replace(/\*[A-Z0-9]{5,}$/, '');
  }

  s = cleanSpaces(s);

  if (!s) return cleanSpaces(rawDesc).slice(0, 60) || 'Transaction';
  // Title-case all-caps strings
  if (s === s.toUpperCase() && s.length > 3) {
    s = s
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return s.slice(0, 80);
}

const KEYWORD_CATEGORY_GROUPS: Array<{
  patterns: RegExp[];
  targetCandidates: string[];
}> = [
  {
    targetCandidates: ['Transfers & Debt Payments'],
    patterns: [
      /\b(transferencia|traspaso|bizum|pago tarjeta|cuota tarjeta|liquidaci[oó]n(?: de)? tarjeta|credit card payment|card autopay|internal transfer|own account|entre cuentas|pr[eé]stamo|loan repayment|debt payment|pago deuda|financiaci[oó]n)\b/i,
    ],
  },
  {
    targetCandidates: ['Income & Deposits'],
    patterns: [
      /\b(n[oó]mina|payroll|salary|salario|sueldo|devoluci[oó]n|refund|reembolso|cashback|cash back|ingreso|abono)\b/i,
    ],
  },
  {
    targetCandidates: ['IBI & Taxes'],
    patterns: [
      /\b(ibi|ayuntamiento|ajuntament|agencia tributaria|hacienda|impuesto|tributo|tributos|basura|irs|tax|council tax|suma gesti[oó]n)\b/i,
    ],
  },
  {
    targetCandidates: ['Telephone & Internet'],
    patterns: [
      /\b(movistar|telef[oó]nica|vodafone|orange|m[aá]sm[oó]vil|masmovil|digi|pepephone|yoigo|o2|jazztel|simyo|lowi|fibra|tel[eé]fono|telefon[ií]a|cuota internet|servicio internet|at&t|verizon|t-mobile|comcast)\b/i,
    ],
  },
  {
    targetCandidates: ['Insurance & Bank Fees'],
    patterns: [
      /\b(dkv|sanitas|adeslas|mapfre|axa|allianz|mutua|l[ií]nea directa|zurich|caser|seguro|seguros|insurance|comisi[oó]n|mantenimiento|atm fee|overdraft|bank fee|interest charge)\b/i,
    ],
  },
  {
    targetCandidates: ['Breakfast & Cafes'],
    patterns: [
      /\b(sandwichez|starbucks|cafeter[ií]a|caf[eé]|cafe|coffee|bakery|panader[ií]a|panaderia|forn|pastisseria|granier|santagloria|vivari|turris|macxipan|la granja|granja|desayuno|brunch|croissant|costa coffee|dunkin)\b/i,
    ],
  },
  {
    targetCandidates: ['Groceries'],
    patterns: [
      /\b(mercadona|carrefour|lidl|aldi|consum|bonpreu|esclat|caprabo|alcampo|eroski|dia|supermerc\w*|supermarket|ametller|condis|sorli|hipercor|whole foods|trader joe|grocery|groceries|charcuteria|fruteria|carniceria|vergel)\b/i,
    ],
  },
  {
    targetCandidates: ['Transport'],
    patterns: [
      /\b(tmb|renfe|fgc|metro|bus|autobus|uber|cabify|bolt|taxi|repsol|cepsa|galp|bp|shell|petromiralles|gasolinera|parking|aparcamiento|saba|bicing|peaje|autopista|fuel|transit|metrocard|oyster)\b/i,
    ],
  },
  {
    targetCandidates: ['Travel'],
    patterns: [
      /\b(iberia|vueling|ryanair|easyjet|air france|lufthansa|british airways|booking|airbnb|hotel|hostal|marriott|hilton|expedia|edreams|aeropuerto|airport|flight|vuelo|airline)\b/i,
    ],
  },
  {
    targetCandidates: ['Housing & Utilities'],
    patterns: [
      /\b(endesa|iberdrola|naturgy|holaluz|repsol luz|aig[uü]es|agua|water|gas|electricidad|electricity|luz|alquiler|rent|hipoteca|mortgage|comunidad propietarios|finca|fincas|finques)\b/i,
    ],
  },
  {
    targetCandidates: ['Plants'],
    patterns: [
      /\b(vivero|viveros|vivers|florister[ií]a|florist|garden cent(?:er|re)|plantas|plants|jard[ií]n|jardiner[ií]a|verdecora|fronda|bordas)\b/i,
    ],
  },
  {
    targetCandidates: ['Clothes & Shoes', 'Shoes', 'Clothes'],
    patterns: [
      /\b(zapater[ií]a|calzado|shoe|shoes|ropa|apparel|fashion|zara|mango|pull&bear|bershka|stradivarius|h&m|uniqlo|primark|massimo dutti|oysho|springfield|cortefiel|desigual|bimba y lola|camper|geox|clarks|skechers|sketchers|foot locker|jd sports|nike|adidas|converse|vans|dr martens)\b/i,
    ],
  },
  {
    targetCandidates: ['Shopping & Retail'],
    patterns: [
      /\b(amazon(?!\s*prime)|amzn|corte ingl[eé]s|decathlon|ikea|fnac|mediamarkt|leroy merlin|aliexpress|temu|shein|apple store|bazar)\b/i,
    ],
  },
  {
    targetCandidates: ['Subscriptions & Software'],
    patterns: [
      /\b(netflix|spotify|apple\.com|google\s*play|google|amazon prime|prime video|disney|hbo|max|youtube|adobe|microsoft|openai|chatgpt|icloud|dropbox|patreon|substack|gimnasio|gym|dir|metropolitan|weon)\b/i,
    ],
  },
  {
    targetCandidates: ['Healthcare & Pharmacy', 'Health & Pharmacy'],
    patterns: [
      /\b(farmacia|pharmacy|cl[ií]nica|clinica|hospital|dentista|dentist|[oó]ptica|optica|m[eé]dico|salud|fisioterapia)\b/i,
    ],
  },
  {
    targetCandidates: ['Dining & Takeout'],
    patterns: [
      /\b(restaurante|restaurant|rest\.?|glovo|ubereats|uber eats|just eat|deliveroo|mcdonald|burger|kfc|domino|telepizza|pizza|sushi|ramen|tapas|bistro|taberna|cervecer[ií]a|bar|la flauta|casa carme)\b/i,
    ],
  },
];

export function categorizeTransactionDeterministic(params: {
  merchant: string;
  rawDescription: string;
  type: 'debit' | 'credit';
  categories: CategoryDefinition[];
  learnedRules: MerchantRule[];
  statementAccountType?: 'checking' | 'credit_card' | 'savings';
}): { category: string; confidence: number } {
  const haystack = `${params.merchant} ${params.rawDescription}`
    .toLowerCase()
    .replace(/\bcompra\s+internet\b/g, ' ');
  const normalizedHaystack = haystack
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const validMap = new Map(params.categories.map((c) => [c.name.toLowerCase(), c.name]));

  // 1. User's learned merchant / company rules (longest/most specific pattern wins first)
  const orderedRules = [...params.learnedRules].sort(
    (a, b) => (b.pattern?.length ?? 0) - (a.pattern?.length ?? 0)
  );
  for (const rule of orderedRules) {
    const pat = (rule.pattern || '').trim();
    if (!pat) continue;
    const normPat = pat
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      haystack.includes(pat.toLowerCase()) ||
      (normPat.length >= 2 && normalizedHaystack.includes(normPat))
    ) {
      const matched = validMap.get(rule.category.toLowerCase());
      if (matched) return { category: matched, confidence: 1 };
    }
  }

  // 2. Match user's custom category names directly (e.g. "Table Tennis", "Pet Care")
  for (const cat of params.categories) {
    if (cat.name === 'Other') continue;
    const catLower = cat.name.toLowerCase().trim();
    if (catLower.length >= 3 && haystack.includes(catLower)) {
      return { category: cat.name, confidence: 0.9 };
    }
  }

  // 3. Credits default toward Transfers & Debt Payments (for card repayments) or Income & Deposits
  if (params.type === 'credit') {
    const transferName = validMap.get('transfers & debt payments');
    if (
      transferName &&
      (/\b(traspaso|transferencia propia|entre cuentas|credit card payment|card autopay|pago tarjeta|pago recibo|domiciliaci[oó]n recibo|payment thank you)\b/i.test(
        haystack
      ) ||
        (params.statementAccountType === 'credit_card' &&
          /^(?:pago|pago\s+total|pago\s+mensual|recibo)\b/i.test(
            params.rawDescription.trim().toLowerCase()
          )))
    ) {
      return { category: transferName, confidence: 0.94 };
    }
    const incomeName = validMap.get('income & deposits');
    if (incomeName) {
      return { category: incomeName, confidence: 0.88 };
    }
  }

  // 4. Multilingual merchant & keyword rules
  for (const group of KEYWORD_CATEGORY_GROUPS) {
    if (group.patterns.some((rx) => rx.test(haystack))) {
      for (const candidate of group.targetCandidates) {
        const hit = validMap.get(candidate.toLowerCase());
        if (hit) return { category: hit, confidence: 0.86 };
      }
    }
  }

  // 5. Fallback to category descriptions
  for (const cat of params.categories) {
    if (!cat.description) continue;
    const keywords = cat.description
      .toLowerCase()
      .split(/[^a-zà-ÿ0-9]+/)
      .filter((w) => w.length >= 4);
    if (keywords.some((kw) => haystack.includes(kw))) {
      return { category: cat.name, confidence: 0.72 };
    }
  }

  const other =
    params.categories.find((c) => c.name === 'Other')?.name ??
    params.categories[0]?.name ??
    'Other';
  return { category: other, confidence: 0.6 };
}

function collapseIbanWhitespace(text: string): string {
  return text.replace(
    /\b([A-Z]{2}\d{2}(?:[\s-]*[\d*•xX]){10,34})/g,
    (m) => m.replace(/[\s-]+/g, '')
  );
}

function detectBankAndAccountMetadata(
  fullText: string,
  filename: string,
  accounts: BankAccount[]
): {
  bankName: string;
  accountLabel: string;
  statementAccountType: 'checking' | 'credit_card' | 'savings';
  detectedLastFour: string;
  matchedAccountId: string | null;
} {
  const lines = fullText.split(/\r?\n/);
  const headerSlice = lines.slice(0, 35).join('\n');
  const combined = `${filename}\n${fullText.slice(0, 8000)}`;
  const lower = combined.toLowerCase();
  const headerLower = `${filename}\n${headerSlice}`.toLowerCase();

  const knownBanks: Array<[RegExp, string]> = [
    [/\b(banco\s+)?sabadell\b/i, 'Banco Sabadell'],
    [/\bcaixabank\b|\bla\s+caixa\b/i, 'CaixaBank'],
    [/\bbbva\b/i, 'BBVA'],
    [/\bsantander\b/i, 'Santander'],
    [/\bopenbank\b/i, 'Openbank'],
    [/\bing\b/i, 'ING'],
    [/\brevolut\b/i, 'Revolut'],
    [/\bn26\b/i, 'N26'],
    [/\bbankinter\b/i, 'Bankinter'],
    [/\babanca\b/i, 'Abanca'],
    [/\bunicaja\b/i, 'Unicaja'],
    [/\bibercaja\b/i, 'Ibercaja'],
    [/\bwise\b/i, 'Wise'],
    [/\bchase\b/i, 'Chase'],
    [/\bamerican\s+express\b|\bamex\b/i, 'American Express'],
    [/\bbank\s+of\s+america\b/i, 'Bank of America'],
    [/\bbarclays\b/i, 'Barclays'],
    [/\bhsbc\b/i, 'HSBC'],
    [/\bmonzo\b/i, 'Monzo'],
  ];

  let bankName = 'Bank Statement';
  for (const [rx, name] of knownBanks) {
    if (rx.test(combined)) {
      bankName = name;
      break;
    }
  }

  const looksCurrent =
    /\b(current\s+account|checking|cuenta\s+corriente|extracto\s+de\s+cuenta|movimientos\s+de\s+cuenta|list\s+of\s+transactions|available\s+balance|saldo\s+disponible)\b/i.test(
      headerLower
    ) ||
    /\b(?:account|cuenta|iban)\s*:\s*[A-Z]{2}\d{2}/i.test(collapseIbanWhitespace(headerSlice));

  const looksSavings =
    /\b(savings\s+account|cuenta\s+de\s+ahorro|ahorros)\b/i.test(headerLower);

  const looksCredit =
    !looksCurrent &&
    /\b(credit\s+card|tarjeta\s+de\s+cr[eé]dito|extracto\s+tarjeta|cr[eé]dito\s+santander|cr[eé]dito\s*[–-]\s*titular|l[ií]mite\s+de\s+cr[eé]dito|importe\s+extracto\s+anterior|deuda\s+pendiente|visa\s+classic|visa\s+oro|mastercard\s+credit|amex)\b/i.test(
      lower
    );

  const statementAccountType: 'checking' | 'credit_card' | 'savings' = looksCredit
    ? 'credit_card'
    : looksSavings
      ? 'savings'
      : 'checking';

  let detectedLastFour = '';

  if (statementAccountType === 'credit_card') {
    // Ignore debit-account billing lines like "Cuenta de cargo ES5300750002*******49794"
    const creditCandidateText = lines
      .filter((l) => !/\b(cuenta\s+de\s+cargo|debit\s+account|direct\s+debit)\b/i.test(l))
      .join('\n');
    const cardMatch =
      creditCandidateText.match(/(?:\*{2,}|•{2,}|x{2,})\s*\d*(\d{4})\b/i) ??
      creditCandidateText.match(
        /\b(?:ending\s+in|terminada\s+en|tarjeta\s*(?:n[º°o.]?)?\s*:?)\s*[*•x\s]*\d*(\d{4})\b/i
      );
    if (cardMatch?.[1]) {
      detectedLastFour = cardMatch[1];
    }
  } else {
    // Prefer top-of-PDF account / IBAN lines and strip transaction-level debit-card markers like "Tarj. :*316400"
    const accountHeaderLines = lines
      .slice(0, 35)
      .filter((l) => !/\btarj\.?\s*:?\s*[*•x\d]+/i.test(l))
      .map(collapseIbanWhitespace)
      .join('\n');

    const accountMatch =
      accountHeaderLines.match(
        /\b(?:account|cuenta|iban)\s*(?:n[º°o.]?|number|#|:)?\s*(?:[A-Z]{2}\d{2}[0-9*•xX]*|[*•xX\d]+)(\d{4})\b/i
      ) ??
      accountHeaderLines.match(/\b[A-Z]{2}\d{2}[0-9*•xX]{8,}(\d{4})\b/) ??
      accountHeaderLines.match(/(?:\*{2,}|•{2,}|x{2,})\s*\d*(\d{4})\b/i) ??
      collapseIbanWhitespace(combined).match(/\b[A-Z]{2}\d{2}[0-9*•xX]{8,}(\d{4})\b/);

    if (accountMatch?.[1]) {
      detectedLastFour = accountMatch[1];
    }
  }

  const compatible = accounts.filter((a) => a.accountType === statementAccountType);
  const pool = compatible.length > 0 ? compatible : accounts;
  let matchedAccountId: string | null = null;
  if (detectedLastFour) {
    matchedAccountId =
      pool.find(
        (a) =>
          a.lastFour &&
          (a.lastFour === detectedLastFour ||
            (a.lastFour.length >= 3 && detectedLastFour.endsWith(a.lastFour)))
      )?.id ?? null;
  }
  if (!matchedAccountId && bankName !== 'Bank Statement') {
    matchedAccountId =
      pool.find((a) =>
        a.institution.toLowerCase().includes(bankName.toLowerCase())
      )?.id ?? null;
  }

  const typeLabel =
    statementAccountType === 'credit_card'
      ? 'Credit Card'
      : statementAccountType === 'savings'
        ? 'Savings Account'
        : 'Current Account';
  const accountLabel = detectedLastFour
    ? `${typeLabel} •••• ${detectedLastFour}`
    : `${bankName !== 'Bank Statement' ? bankName : typeLabel}`;

  return {
    bankName,
    accountLabel,
    statementAccountType,
    detectedLastFour,
    matchedAccountId,
  };
}

export async function parsePdfStatementLocally(params: {
  pdfBuffer: Buffer;
  filename: string;
  categories: CategoryDefinition[];
  accounts: BankAccount[];
  learnedRules: MerchantRule[];
  overrideMonth?: string;
}): Promise<ParsedStatementResult | null> {
  const extracted = await extractStructuredPdfRows(params.pdfBuffer);
  if (!extracted) return null;

  const { rows, fullText } = extracted;
  const currency = detectCurrency(fullText);
  const dateOrder = detectDateOrder(fullText, currency);
  const refYear = detectReferenceYear(fullText, params.overrideMonth);
  const columnLayout = detectColumnLayout(rows);

  const meta = detectBankAndAccountMetadata(
    fullText,
    params.filename,
    params.accounts
  );

  interface DraftTx {
    date: string;
    descriptionParts: string[];
    amount: number;
    explicitSign: '+' | '-' | null;
    amountX: number;
    type: 'debit' | 'credit';
    lastRowY: number;
    lastRowPage: number;
    lastRowHeight: number;
  }

  // First pass: check whether dated rows typically end with 2 numeric columns (Amount + Balance)
  let datedRowsCount = 0;
  let twoPlusAmountRows = 0;
  for (const row of rows) {
    if (isIgnorableHeaderOrFooter(row.text)) continue;
    const d = parseDateFromTextStart(row.text, dateOrder, refYear);
    if (!d) continue;
    const amounts = extractRowAmounts(row);
    if (amounts.length > 0) {
      datedRowsCount += 1;
      if (amounts.length >= 2) twoPlusAmountRows += 1;
    }
  }
  const statementHasBalanceCol =
    columnLayout.balanceX !== undefined ||
    (datedRowsCount >= 2 && twoPlusAmountRows / datedRowsCount >= 0.6);

  const drafts: DraftTx[] = [];

  for (const row of rows) {
    if (isIgnorableHeaderOrFooter(row.text)) continue;

    const firstDate = parseDateFromTextStart(row.text, dateOrder, refYear);
    const amounts = extractRowAmounts(row);

    if (firstDate && amounts.length > 0) {
      let chosenAmount: ParsedAmountToken;
      if (amounts.length === 1) {
        chosenAmount = amounts[0];
      } else if (statementHasBalanceCol) {
        // Rightmost token is running balance; take the amount just before it
        chosenAmount = amounts[amounts.length - 2];
      } else {
        chosenAmount = amounts[amounts.length - 1];
      }

      // Remove leading date (+ optional second value date) and trailing amount/balance from description
      let desc = row.text.slice(firstDate.matchLength).trim();
      const secondDate = parseDateFromTextStart(desc, dateOrder, refYear);
      if (secondDate) {
        desc = desc.slice(secondDate.matchLength).trim();
      }

      for (const amt of amounts) {
        const idx = desc.lastIndexOf(amt.raw);
        if (idx !== -1 && idx >= desc.length - amt.raw.length - 40) {
          desc = `${desc.slice(0, idx)} ${desc.slice(idx + amt.raw.length)}`;
        }
      }
      desc = cleanSpaces(desc);

      // Determine provisional debit vs credit (finalized after checking credit-card sign convention)
      let txType: 'debit' | 'credit' = 'debit';
      if (chosenAmount.explicitSign === '+') {
        txType = 'credit';
      } else if (chosenAmount.explicitSign === '-') {
        txType = 'debit';
      } else if (
        columnLayout.creditX !== undefined &&
        columnLayout.debitX !== undefined
      ) {
        const distCredit = Math.abs(chosenAmount.x - columnLayout.creditX);
        const distDebit = Math.abs(chosenAmount.x - columnLayout.debitX);
        txType = distCredit < distDebit ? 'credit' : 'debit';
      } else if (
        /\b(n[oó]mina|payroll|salary|salario|sueldo|abono|devoluci[oó]n|refund|reembolso|cashback|transferencia recibida|bizum recibido|payment received|thank you|ingreso)\b/i.test(
          desc
        )
      ) {
        txType = 'credit';
      }

      drafts.push({
        date: firstDate.isoDate,
        descriptionParts: desc ? [desc] : [],
        amount: chosenAmount.absValue,
        explicitSign: chosenAmount.explicitSign,
        amountX: chosenAmount.x,
        type: txType,
        lastRowY: row.y,
        lastRowPage: row.page,
        lastRowHeight: row.height,
      });
    } else if (
      !firstDate &&
      amounts.length === 0 &&
      drafts.length > 0 &&
      row.text.length >= 3 &&
      row.text.length <= 120
    ) {
      const prev = drafts[drafts.length - 1];
      const samePage = prev.lastRowPage === row.page;
      const verticalDist = prev.lastRowY - row.y;
      if (
        samePage &&
        verticalDist > 0 &&
        verticalDist <= prev.lastRowHeight * 2.4 &&
        !/^(fecha|date|iban|cuenta|account|tarjeta|card|p[aá]gina|page|t\.?\s*cambio|importe\s+en\s+divisa|exchange\s+rate|tipo\s+de\s+cambio)\b/i.test(
          row.text
        )
      ) {
        prev.descriptionParts.push(row.text);
        prev.lastRowY = row.y;
      }
    }
  }

  if (drafts.length === 0) {
    return null;
  }

  // On European credit card statements (e.g., Santander Crédito), purchases are positive (unsigned)
  // while card repayments / refunds are negative (-315,82 € PAGO). Flip negative rows to credit.
  if (meta.statementAccountType === 'credit_card') {
    const unsignedCount = drafts.filter((d) => d.explicitSign === null).length;
    if (unsignedCount > 0) {
      for (const d of drafts) {
        if (d.explicitSign === '-') {
          d.type = 'credit';
        }
      }
    }
  }

  const transactions = drafts.map((d) => {
    const rawDescription =
      cleanSpaces(d.descriptionParts.join(' ')) || 'Bank Transaction';
    const merchant = cleanMerchantName(rawDescription);
    const { category, confidence } = categorizeTransactionDeterministic({
      merchant,
      rawDescription,
      type: d.type,
      categories: params.categories,
      learnedRules: params.learnedRules,
      statementAccountType: meta.statementAccountType,
    });
    return {
      date: d.date,
      merchant,
      rawDescription: rawDescription.slice(0, 240),
      amount: d.amount,
      type: d.type,
      category,
      confidence,
    };
  });

  const sortedDates = transactions
    .map((t) => t.date)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const periodStart = sortedDates[0] || `${refYear}-01-01`;
  const periodEnd = sortedDates[sortedDates.length - 1] || periodStart;

  // Pick the most frequent transaction month as statementMonth unless overridden
  const monthCounts = new Map<string, number>();
  for (const d of sortedDates) {
    const ym = d.slice(0, 7);
    monthCounts.set(ym, (monthCounts.get(ym) ?? 0) + 1);
  }
  const primaryMonth =
    params.overrideMonth && /^\d{4}-\d{2}$/.test(params.overrideMonth)
      ? params.overrideMonth
      : Array.from(monthCounts.entries()).sort(
          (a, b) => b[1] - a[1] || b[0].localeCompare(a[0])
        )[0]?.[0] || periodEnd.slice(0, 7);

  return {
    bankName: meta.bankName,
    accountLabel: meta.accountLabel,
    statementAccountType: meta.statementAccountType,
    detectedLastFour: meta.detectedLastFour,
    matchedAccountId: meta.matchedAccountId,
    statementMonth: primaryMonth,
    periodStart,
    periodEnd,
    currency,
    transactions,
  };
}

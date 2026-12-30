import { Question } from '../types';

export interface MathReasoningDetection {
  isMathOrReasoning: boolean;
  category: 'Math' | 'Reasoning' | null;
}

const MATH_METADATA_KEYWORDS = [
  'math',
  'maths',
  'mathematics',
  'quant',
  'quantitative',
  'aptitude',
  'arithmetic',
  'algebra',
  'geometry',
  'trigonometry',
  'mensuration',
  'calculus',
  'statistics',
  'number system',
  'percentage',
  'profit',
  'loss',
  'interest',
  'ratio',
  'proportion',
  'average',
  'simplification',
  'surds',
  'indices',
  'lcm',
  'hcf',
  'permutation',
  'combination',
  'probability',
  'data interpretation',
  'di',
  'time and work',
  'speed and distance',
  'numerical ability',
  'गणित',
  'अंकगणित',
  'संख्यात्मक',
];

const REASONING_METADATA_KEYWORDS = [
  'reason',
  'reasoning',
  'mental ability',
  'general intelligence',
  'logical',
  'logic',
  'analytical',
  'coding',
  'decoding',
  'syllogism',
  'puzzle',
  'seating',
  'blood relation',
  'direction sense',
  'number series',
  'analogy',
  'venn',
  'calendar',
  'clock',
  'dice',
  'तर्कशक्ति',
  'रीजनिंग',
  'मानसिक योग्यता',
];

const MATH_TEXT_PATTERNS = [
  /\d+\s*[+\-×÷*/^=]\s*\d+/,
  /\b\d+(?:\.\d+)?\s*%/,
  /(?:√|sqrt)\s*\(?\s*\d+/i,
  /\b(?:find the value|simplify|what will come in place of|compound interest|simple interest|selling price|cost price|marked price|profit\s*%?|loss\s*%?|ratio of|average of|lcm|hcf|perimeter|area of|volume of|circumference|speed of|train|km\/hr|km\/h|m\/s)\b/i,
  /(?:प्रतिशत|मान ज्ञात|सरल कीजिए|चक्रवृद्धि ब्याज|साधारण ब्याज|क्रय मूल्य|विक्रय मूल्य|औसत|अनुपात|क्षेत्रफल|आयतन|चाल)/,
];

const REASONING_TEXT_PATTERNS = [
  /\b(?:next number in the series|missing number|find the odd|code language|coded as|in a certain code|seating arrangement|blood relation|syllogism|mirror image|water image|number series)\b/i,
  /\b\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(?:\?|__|\d+)/,
  /(?:अगली संख्या|लुप्त संख्या|कूट भाषा|संबंध|दर्पण प्रतिबिंब|श्रृंखला)/,
];

function containsWordOrPhrase(haystack: string, keyword: string): boolean {
  if (keyword === 'di') {
    return /\bdi\b/i.test(haystack);
  }
  return haystack.includes(keyword);
}

export function detectMathOrReasoningQuestion(question?: Question | null): MathReasoningDetection {
  if (!question) {
    return { isMathOrReasoning: false, category: null };
  }

  const meta = `${question.subject_name || ''} ${question.topic_name || ''} ${question.subtopic || ''}`.toLowerCase();

  for (const kw of MATH_METADATA_KEYWORDS) {
    if (containsWordOrPhrase(meta, kw)) {
      return { isMathOrReasoning: true, category: 'Math' };
    }
  }

  for (const kw of REASONING_METADATA_KEYWORDS) {
    if (containsWordOrPhrase(meta, kw)) {
      return { isMathOrReasoning: true, category: 'Reasoning' };
    }
  }

  const text = `${question.question_en || ''} ${question.question_hi || ''}`;
  const hasDigits = /\d/.test(text);

  if (hasDigits) {
    for (const pattern of MATH_TEXT_PATTERNS) {
      if (pattern.test(text)) {
        return { isMathOrReasoning: true, category: 'Math' };
      }
    }
  }

  for (const pattern of REASONING_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      return { isMathOrReasoning: true, category: 'Reasoning' };
    }
  }

  return { isMathOrReasoning: false, category: null };
}

type Token =
  | { type: 'number'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'percent' }
  | { type: 'sqrt' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function tokenize(rawExpr: string): Token[] {
  const expr = rawExpr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/√/g, 'sqrt')
    .replace(/\s+/g, '');

  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];

    if (expr.slice(i, i + 4).toLowerCase() === 'sqrt') {
      if (
        tokens.length > 0 &&
        (tokens[tokens.length - 1].type === 'number' ||
          tokens[tokens.length - 1].type === 'rparen' ||
          tokens[tokens.length - 1].type === 'percent')
      ) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'sqrt' });
      i += 4;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === '.') {
          dotCount += 1;
          if (dotCount > 1) throw new Error('Invalid number');
        }
        numStr += expr[i];
        i += 1;
      }
      if (numStr === '.') throw new Error('Invalid number');
      const num = Number(numStr);
      if (!Number.isFinite(num)) throw new Error('Number out of range');
      if (
        tokens.length > 0 &&
        (tokens[tokens.length - 1].type === 'rparen' || tokens[tokens.length - 1].type === 'percent')
      ) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'number', value: num });
      continue;
    }

    if (ch === '(') {
      if (
        tokens.length > 0 &&
        (tokens[tokens.length - 1].type === 'number' ||
          tokens[tokens.length - 1].type === 'rparen' ||
          tokens[tokens.length - 1].type === 'percent')
      ) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    if (ch === '%') {
      tokens.push({ type: 'percent' });
      i += 1;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    throw new Error(`Unsupported character "${ch}"`);
  }

  return tokens;
}

export function formatCalculatorNumber(num: number): string {
  if (!Number.isFinite(num)) return 'Error';
  if (Object.is(num, -0) || Math.abs(num) < 1e-12) return '0';
  const cleaned = Number(num.toPrecision(12));
  if (Math.abs(cleaned) >= 1e12 || (Math.abs(cleaned) > 0 && Math.abs(cleaned) < 1e-8)) {
    return cleaned.toExponential(6).replace(/\.?0+e/, 'e');
  }
  return String(cleaned);
}

export function evaluateSafeExpression(rawExpr: string): { ok: true; value: number; formatted: string } | { ok: false; error: string } {
  const trimmed = rawExpr.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty expression' };
  }

  try {
    const tokens = tokenize(trimmed);
    if (tokens.length === 0) {
      return { ok: false, error: 'Empty expression' };
    }

    let pos = 0;

    const peek = (): Token | undefined => tokens[pos];
    const consume = (): Token => tokens[pos++];

    // Expression -> Term (('+' | '-') Term)*
    const parseExpression = (): number => {
      let left = parseTerm();
      while (
        peek()?.type === 'op' &&
        ((peek() as { type: 'op'; value: string }).value === '+' ||
          (peek() as { type: 'op'; value: string }).value === '-')
      ) {
        const op = (consume() as { type: 'op'; value: '+' | '-' }).value;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    };

    // Term -> Power (('*' | '/') Power)*
    const parseTerm = (): number => {
      let left = parsePower();
      while (peek()?.type === 'op' && ((peek() as { type: 'op'; value: string }).value === '*' || (peek() as { type: 'op'; value: string }).value === '/')) {
        const op = (consume() as { type: 'op'; value: '*' | '/' }).value;
        const right = parsePower();
        if (op === '/') {
          if (right === 0) throw new Error('Division by zero');
          left = left / right;
        } else {
          left = left * right;
        }
      }
      return left;
    };

    // Power -> Unary ('^' Power)?
    const parsePower = (): number => {
      const base = parseUnary();
      if (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '^') {
        consume();
        const exponent = parsePower();
        const result = Math.pow(base, exponent);
        if (!Number.isFinite(result)) throw new Error('Math error');
        return result;
      }
      return base;
    };

    // Unary -> ('+' | '-' | 'sqrt') Unary | Postfix
    const parseUnary = (): number => {
      const t = peek();
      if (t?.type === 'op' && t.value === '+') {
        consume();
        return parseUnary();
      }
      if (t?.type === 'op' && t.value === '-') {
        consume();
        return -parseUnary();
      }
      if (t?.type === 'sqrt') {
        consume();
        const val = parseUnary();
        if (val < 0) throw new Error('Invalid √ input');
        return Math.sqrt(val);
      }
      return parsePostfix();
    };

    // Postfix -> Primary ('%')*
    const parsePostfix = (): number => {
      let val = parsePrimary();
      while (peek()?.type === 'percent') {
        consume();
        val = val / 100;
      }
      return val;
    };

    // Primary -> Number | '(' Expression ')'
    const parsePrimary = (): number => {
      const t = peek();
      if (!t) throw new Error('Incomplete expression');
      if (t.type === 'number') {
        consume();
        return t.value;
      }
      if (t.type === 'lparen') {
        consume();
        const val = parseExpression();
        const closing = peek();
        if (!closing || closing.type !== 'rparen') {
          throw new Error('Missing )');
        }
        consume();
        return val;
      }
      throw new Error('Invalid syntax');
    };

    const result = parseExpression();
    if (pos < tokens.length) {
      throw new Error('Unexpected input');
    }
    if (!Number.isFinite(result)) {
      throw new Error('Result undefined');
    }

    return {
      ok: true,
      value: result,
      formatted: formatCalculatorNumber(result),
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Invalid expression',
    };
  }
}

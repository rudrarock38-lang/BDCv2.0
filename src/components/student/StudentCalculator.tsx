import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Calculator as CalculatorIcon,
  Delete,
  GripHorizontal,
  Minus,
  Pin,
  PinOff,
  RotateCcw,
} from 'lucide-react';
import { evaluateSafeExpression } from '../../lib/safeCalculator';

interface StudentCalculatorProps {
  isOpen: boolean;
  onClose: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
  category?: 'Math' | 'Reasoning' | null;
}

interface HistoryEntry {
  expr: string;
  result: string;
}

const BINARY_OPS = new Set(['+', '−', '×', '÷', '-', '*', '/', '^']);

function autoCloseParens(expr: string): string {
  let open = 0;
  let close = 0;
  for (const ch of expr) {
    if (ch === '(') open += 1;
    else if (ch === ')') close += 1;
  }
  if (open > close) {
    return expr + ')'.repeat(open - close);
  }
  return expr;
}

export const StudentCalculator: React.FC<StudentCalculatorProps> = ({
  isOpen,
  onClose,
  isPinned,
  onTogglePin,
  category,
}) => {
  const [expression, setExpression] = useState<string>('');
  const [displayValue, setDisplayValue] = useState<string>('0');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [justEvaluated, setJustEvaluated] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({
    dragging: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setDragOffset({ x: 0, y: 0 });
    }
  }, [isOpen]);

  const livePreview = useMemo(() => {
    if (!expression || justEvaluated) return null;
    const candidate = autoCloseParens(expression);
    const res = evaluateSafeExpression(candidate);
    if (res.ok && res.formatted !== expression) {
      return res.formatted;
    }
    return null;
  }, [expression, justEvaluated]);

  if (!isOpen) return null;

  const handleClear = () => {
    setExpression('');
    setDisplayValue('0');
    setErrorText(null);
    setJustEvaluated(false);
  };

  const handleBackspace = () => {
    setErrorText(null);
    if (justEvaluated) {
      setExpression('');
      setDisplayValue('0');
      setJustEvaluated(false);
      return;
    }
    if (!expression) return;
    const next = expression.endsWith('√(') ? expression.slice(0, -2) : expression.slice(0, -1);
    setExpression(next);
    setDisplayValue(next || '0');
  };

  const appendDigitOrDot = (token: string) => {
    setErrorText(null);
    let base = justEvaluated ? '' : expression;

    if (token === '.') {
      const lastSegment = base.split(/[+\-×÷*/^()%]/).pop() || '';
      if (lastSegment.includes('.')) return;
      if (!lastSegment) {
        base += '0';
      }
    }

    if (token === '00' && (!base || BINARY_OPS.has(base.slice(-1)) || base.slice(-1) === '(')) {
      token = '0';
    }

    const next = base + token;
    setExpression(next);
    setDisplayValue(next);
    setJustEvaluated(false);
  };

  const appendOperator = (op: '+' | '−' | '×' | '÷') => {
    setErrorText(null);
    let base = justEvaluated ? displayValue : expression;
    if (!base) {
      if (op === '−') {
        setExpression('−');
        setDisplayValue('−');
        setJustEvaluated(false);
      }
      return;
    }
    const lastChar = base.slice(-1);
    if (BINARY_OPS.has(lastChar)) {
      base = base.slice(0, -1);
    }
    const next = base + op;
    setExpression(next);
    setDisplayValue(next);
    setJustEvaluated(false);
  };

  const appendRawToken = (token: string) => {
    setErrorText(null);
    if (token === '√(') {
      const base = justEvaluated ? '' : expression;
      const next = base + '√(';
      setExpression(next);
      setDisplayValue(next);
      setJustEvaluated(false);
      return;
    }

    if (token === '^2') {
      const base = justEvaluated ? displayValue : expression;
      if (!base) return;
      const lastChar = base.slice(-1);
      if (BINARY_OPS.has(lastChar) || lastChar === '(') return;
      const next = base + '^2';
      setExpression(next);
      setDisplayValue(next);
      setJustEvaluated(false);
      return;
    }

    if (token === '%') {
      const base = justEvaluated ? displayValue : expression;
      if (!base) return;
      const lastChar = base.slice(-1);
      if (BINARY_OPS.has(lastChar) || lastChar === '(') return;
      const next = base + '%';
      setExpression(next);
      setDisplayValue(next);
      setJustEvaluated(false);
      return;
    }

    if (token === '(') {
      const base = justEvaluated ? '' : expression;
      const next = base + '(';
      setExpression(next);
      setDisplayValue(next);
      setJustEvaluated(false);
      return;
    }

    if (token === ')') {
      const base = justEvaluated ? '' : expression;
      const openCount = (base.match(/\(/g) || []).length;
      const closeCount = (base.match(/\)/g) || []).length;
      if (openCount <= closeCount) return;
      const next = base + ')';
      setExpression(next);
      setDisplayValue(next);
      setJustEvaluated(false);
    }
  };

  const toggleSign = () => {
    setErrorText(null);
    const target = justEvaluated ? displayValue : expression;
    if (!target || target === '0') return;
    if (target.startsWith('−') || target.startsWith('-')) {
      const next = target.slice(1);
      setExpression(next);
      setDisplayValue(next || '0');
    } else if (/^\d+(\.\d+)?$/.test(target)) {
      const next = `−${target}`;
      setExpression(next);
      setDisplayValue(next);
    } else {
      const next = `−(${target})`;
      setExpression(next);
      setDisplayValue(next);
    }
    setJustEvaluated(false);
  };

  const handleEvaluate = () => {
    const raw = (expression || displayValue).trim();
    if (!raw) return;
    const balanced = autoCloseParens(raw);
    const res = evaluateSafeExpression(balanced);
    if (!res.ok) {
      setErrorText(res.error);
      return;
    }

    setErrorText(null);
    setExpression(balanced);
    setDisplayValue(res.formatted);
    setJustEvaluated(true);
    setHistory((prev) => {
      const next = [{ expr: balanced, result: res.formatted }, ...prev];
      return next.slice(0, 3);
    });
  };

  const insertHistoryResult = (value: string) => {
    setErrorText(null);
    const base = justEvaluated ? '' : expression;
    const next = base + value;
    setExpression(next);
    setDisplayValue(next);
    setJustEvaluated(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const key = e.key;
    if (/^[0-9]$/.test(key)) {
      e.preventDefault();
      appendDigitOrDot(key);
    } else if (key === '.') {
      e.preventDefault();
      appendDigitOrDot('.');
    } else if (key === '+') {
      e.preventDefault();
      appendOperator('+');
    } else if (key === '-') {
      e.preventDefault();
      appendOperator('−');
    } else if (key === '*') {
      e.preventDefault();
      appendOperator('×');
    } else if (key === '/') {
      e.preventDefault();
      appendOperator('÷');
    } else if (key === '%') {
      e.preventDefault();
      appendRawToken('%');
    } else if (key === '(' || key === ')') {
      e.preventDefault();
      appendRawToken(key);
    } else if (key === 'Enter' || key === '=') {
      e.preventDefault();
      handleEvaluate();
    } else if (key === 'Backspace') {
      e.preventDefault();
      handleBackspace();
    } else if (key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (key === 'Delete' || key.toLowerCase() === 'c') {
      e.preventDefault();
      handleClear();
    }
  };

  const handleDragPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      originX: dragOffset.x,
      originY: dragOffset.y,
    };
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    const clampedX = Math.max(-520, Math.min(24, dragStateRef.current.originX + dx));
    const clampedY = Math.max(-360, Math.min(40, dragStateRef.current.originY + dy));
    setDragOffset({ x: clampedX, y: clampedY });
  };

  const handleDragPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current.dragging) {
      dragStateRef.current.dragging = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if already released
      }
    }
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="dialog"
      aria-label="Exam Calculator"
      onKeyDown={handleKeyDown}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      style={{
        transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
      }}
      className="fixed sm:absolute bottom-28 sm:bottom-16 right-3 sm:right-5 z-40 w-[276px] sm:w-[292px] rounded-2xl border border-slate-300 bg-white shadow-xl outline-none select-none overflow-hidden"
    >
      {/* Header / Drag Handle */}
      <div
        onPointerDown={handleDragPointerDown}
        onPointerMove={handleDragPointerMove}
        onPointerUp={handleDragPointerUp}
        onDoubleClick={() => setDragOffset({ x: 0, y: 0 })}
        className="flex items-center justify-between px-3 py-2 bg-[#070d1e] text-white cursor-grab active:cursor-grabbing touch-none"
        title="Drag to move · Double-click to reset position"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <CalculatorIcon className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span className="text-xs font-bold tracking-tight whitespace-nowrap">Calculator</span>
          {category && (
            <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
              · {category}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-500 hidden sm:block mr-0.5" />
          <button
            type="button"
            onClick={onTogglePin}
            className={`p-1 rounded-md transition cursor-pointer ${
              isPinned
                ? 'bg-blue-600/30 text-blue-300 hover:bg-blue-600/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
            title={isPinned ? 'Pinned across all subjects (click to unpin)' : 'Auto-show only on Math & Reasoning (click to keep open)'}
            aria-label={isPinned ? 'Unpin calculator' : 'Pin calculator'}
          >
            {isPinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            title="Minimize Calculator (Esc)"
            aria-label="Minimize Calculator"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Display */}
      <div className="bg-[#0f172a] px-3.5 py-2.5 border-b border-slate-800">
        {history.length > 0 && (
          <div className="flex items-center justify-end gap-2 pb-1.5 mb-1 border-b border-slate-800/80 overflow-x-auto scrollbar-none">
            {history.map((item, idx) => (
              <button
                key={`${item.expr}-${idx}`}
                type="button"
                onClick={() => insertHistoryResult(item.result)}
                className="text-[10px] font-mono tabular-nums text-slate-400 hover:text-blue-300 transition whitespace-nowrap shrink-0 cursor-pointer"
                title={`Reuse ${item.result} (${item.expr})`}
              >
                {item.result}
              </button>
            ))}
          </div>
        )}

        <div className="min-h-[16px] text-right font-mono text-[11px] text-slate-400 truncate tabular-nums">
          {justEvaluated ? `${expression} =` : expression || '0'}
        </div>

        <div className="mt-0.5 flex items-baseline justify-end gap-2 min-h-[28px]">
          {errorText ? (
            <span className="text-xs font-semibold text-amber-300 truncate">{errorText}</span>
          ) : (
            <span className="font-mono text-xl font-bold text-white truncate tabular-nums">
              {justEvaluated ? displayValue : livePreview ?? (expression ? displayValue : '0')}
            </span>
          )}
        </div>
      </div>

      {/* Keypad */}
      <div className="p-2.5 bg-slate-50 space-y-1.5">
        {/* Aptitude Function Row */}
        <div className="grid grid-cols-5 gap-1">
          <button
            type="button"
            onClick={() => appendRawToken('(')}
            className="h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 font-mono text-xs font-bold transition cursor-pointer"
          >
            (
          </button>
          <button
            type="button"
            onClick={() => appendRawToken(')')}
            className="h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 font-mono text-xs font-bold transition cursor-pointer"
          >
            )
          </button>
          <button
            type="button"
            onClick={() => appendRawToken('√(')}
            className="h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 font-mono text-xs font-bold transition cursor-pointer"
            title="Square Root"
          >
            √
          </button>
          <button
            type="button"
            onClick={() => appendRawToken('^2')}
            className="h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 font-mono text-xs font-bold transition cursor-pointer"
            title="Square"
          >
            x²
          </button>
          <button
            type="button"
            onClick={() => appendRawToken('%')}
            className="h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 font-mono text-xs font-bold transition cursor-pointer"
            title="Percent (/ 100)"
          >
            %
          </button>
        </div>

        {/* Standard Arithmetic Grid */}
        <div className="grid grid-cols-4 gap-1.5 font-mono tabular-nums">
          <button
            type="button"
            onClick={handleClear}
            className="h-10 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 text-xs font-extrabold transition cursor-pointer flex items-center justify-center gap-1"
            title="Clear All (C)"
          >
            <RotateCcw className="w-3 h-3" />
            <span>C</span>
          </button>
          <button
            type="button"
            onClick={toggleSign}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 text-sm font-bold transition cursor-pointer"
            title="Toggle +/-"
          >
            ±
          </button>
          <button
            type="button"
            onClick={handleBackspace}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer flex items-center justify-center"
            title="Backspace"
            aria-label="Backspace"
          >
            <Delete className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => appendOperator('÷')}
            className="h-10 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 active:bg-blue-200 text-blue-700 text-base font-bold transition cursor-pointer"
          >
            ÷
          </button>

          {(['7', '8', '9'] as const).map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendDigitOrDot(digit)}
              className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-900 text-sm font-bold transition cursor-pointer"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => appendOperator('×')}
            className="h-10 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 active:bg-blue-200 text-blue-700 text-base font-bold transition cursor-pointer"
          >
            ×
          </button>

          {(['4', '5', '6'] as const).map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendDigitOrDot(digit)}
              className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-900 text-sm font-bold transition cursor-pointer"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => appendOperator('−')}
            className="h-10 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 active:bg-blue-200 text-blue-700 text-base font-bold transition cursor-pointer"
          >
            −
          </button>

          {(['1', '2', '3'] as const).map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendDigitOrDot(digit)}
              className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-900 text-sm font-bold transition cursor-pointer"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => appendOperator('+')}
            className="h-10 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 active:bg-blue-200 text-blue-700 text-base font-bold transition cursor-pointer"
          >
            +
          </button>

          <button
            type="button"
            onClick={() => appendDigitOrDot('00')}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-800 text-xs font-bold transition cursor-pointer"
          >
            00
          </button>
          <button
            type="button"
            onClick={() => appendDigitOrDot('0')}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-900 text-sm font-bold transition cursor-pointer"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => appendDigitOrDot('.')}
            className="h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-900 text-base font-bold transition cursor-pointer"
          >
            .
          </button>
          <button
            type="button"
            onClick={handleEvaluate}
            className="h-10 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-base font-extrabold transition cursor-pointer shadow-2xs"
          >
            =
          </button>
        </div>
      </div>
    </div>
  );
};

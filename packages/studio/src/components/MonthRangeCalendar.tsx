'use client';

import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatYmd, todayTaipeiYmd } from '../episodeMatrix';

export interface DateRange {
  /** YYYY-MM-DD（台北日期） */
  start: string | null;
  /** YYYY-MM-DD（台北日期） */
  end: string | null;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

function parseYmd(ymd: string): { year: number; monthIndex: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return { year: Number(m[1]), monthIndex: Number(m[2]) - 1, day: Number(m[3]) };
}

function formatShortDate(ymd: string, currentYear: number): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  const md = `${p.monthIndex + 1}/${p.day}`;
  return p.year === currentYear ? md : `${p.year}/${md}`;
}

function formatRangeLabel(range: DateRange, currentYear: number): string {
  if (!range.start) return '';
  const startText = formatShortDate(range.start, currentYear);
  if (!range.end) return `${startText} - …`;
  if (range.start === range.end) return startText;
  return `${startText} - ${formatShortDate(range.end, currentYear)}`;
}

interface MonthRangeCalendarProps {
  value: DateRange;
  onChange: (next: DateRange) => void;
}

export function MonthRangeCalendar({ value, onChange }: MonthRangeCalendarProps) {
  const todayYmd = useMemo(() => todayTaipeiYmd(), []);
  const todayParts = useMemo(() => parseYmd(todayYmd)!, [todayYmd]);

  const initialParts = useMemo(
    () => (value.start ? parseYmd(value.start) : null) ?? todayParts,
    // 僅在元件掛載時決定初始顯示月份，之後由上／下個月按鈕控制
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [viewYear, setViewYear] = useState(initialParts.year);
  const [viewMonth, setViewMonth] = useState(initialParts.monthIndex);

  const { leadingEmpty, daysInMonth } = useMemo(() => {
    const firstDow = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    return {
      leadingEmpty: (firstDow + 6) % 7,
      daysInMonth: new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate(),
    };
  }, [viewYear, viewMonth]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleDayClick = (ymd: string) => {
    if (!value.start || (value.start && value.end)) {
      onChange({ start: ymd, end: null });
    } else if (ymd < value.start) {
      onChange({ start: ymd, end: value.start });
    } else {
      onChange({ start: value.start, end: ymd });
    }
  };

  const rangeLabel = formatRangeLabel(value, todayParts.year);
  const hasMultiDayRange = Boolean(value.start && value.end && value.start !== value.end);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-muted-foreground flex-shrink-0">日期範圍</span>
        {value.start && (
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[11px] text-foreground tabular-nums truncate" title={rangeLabel}>
              {rangeLabel}
            </span>
            <button
              type="button"
              onClick={() => onChange({ start: null, end: null })}
              className="text-[11px] text-admin-accent-700 dark:text-admin-accent-300 hover:underline flex-shrink-0"
            >
              清除
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={goPrevMonth}
          className="inline-flex items-center justify-center w-6 h-6 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          aria-label="上個月"
          title="上個月"
        >
          <ChevronLeft size={13} />
        </button>
        <span className="text-xs font-medium text-foreground tabular-nums">
          {viewYear} 年 {viewMonth + 1} 月
        </span>
        <button
          type="button"
          onClick={goNextMonth}
          className="inline-flex items-center justify-center w-6 h-6 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          aria-label="下個月"
          title="下個月"
        >
          <ChevronRight size={13} />
        </button>
      </div>

      <div className="grid grid-cols-7 text-center">
        {WEEKDAYS.map((w) => (
          <span
            key={w}
            className="h-5 flex items-center justify-center text-[10px] font-medium text-muted-foreground select-none"
          >
            {w}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-y-0.5">
        {Array.from({ length: leadingEmpty }, (_, i) => (
          <span key={`e-${i}`} aria-hidden="true" className="h-[23px]" />
        ))}
        {Array.from({ length: daysInMonth }, (_, idx) => {
          const day = idx + 1;
          const ymd = formatYmd(viewYear, viewMonth, day);
          const isStart = value.start === ymd;
          const isEnd = value.end === ymd;
          const isEndpoint = isStart || isEnd;
          const isInBetween = Boolean(value.start && value.end && ymd > value.start && ymd < value.end);
          const isToday = ymd === todayYmd;

          const radiusCls = isStart && hasMultiDayRange
            ? 'rounded-l-md rounded-r-none'
            : isEnd && hasMultiDayRange
              ? 'rounded-r-md rounded-l-none'
              : isInBetween
                ? 'rounded-none'
                : 'rounded-md';

          const stateCls = isEndpoint
            ? 'bg-admin-accent-600 text-white font-medium dark:bg-admin-accent-500 dark:text-white'
            : isInBetween
              ? 'bg-admin-accent-100 text-admin-accent-800 dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
              : 'text-foreground/85 hover:bg-muted';

          const todayCls = isToday && !isEndpoint
            ? 'ring-1 ring-inset ring-admin-accent-500/70 font-medium text-foreground'
            : '';

          return (
            <button
              key={ymd}
              type="button"
              onClick={() => handleDayClick(ymd)}
              aria-pressed={isEndpoint || isInBetween}
              aria-current={isToday ? 'date' : undefined}
              aria-label={`${viewYear}年${viewMonth + 1}月${day}日`}
              className={`h-[23px] w-full flex items-center justify-center text-[11px] leading-none tabular-nums transition-colors ${radiusCls} ${stateCls} ${todayCls}`}
            >
              {day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

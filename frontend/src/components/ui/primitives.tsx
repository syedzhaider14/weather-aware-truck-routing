import clsx from 'clsx';
import { CircleAlert, CircleCheck, OctagonX, TriangleAlert } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

import type { RiskLevelValue } from '../../api/types';
import { levelMeta } from '../../lib/risk';

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      className={clsx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'md' ? 'h-10 px-4 text-sm' : 'h-8 px-2.5 text-xs',
        variant === 'primary' && 'bg-ink text-page hover:bg-ink/85',
        variant === 'secondary' && 'border border-line bg-raised text-ink hover:border-line-strong hover:bg-hover',
        variant === 'ghost' && 'text-ink-2 hover:bg-hover hover:text-ink',
        className,
      )}
      {...props}
    />
  );
}

export function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex rounded-lg border border-line bg-raised p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={clsx(
            'flex-1 rounded-md font-medium transition-colors',
            size === 'md' ? 'h-8 px-3 text-sm' : 'h-7 px-2 text-xs',
            o.value === value ? 'bg-hover text-ink shadow-sm ring-1 ring-line-strong' : 'text-ink-3 hover:text-ink-2',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span>
        <span className="block text-sm text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-xs leading-relaxed text-ink-3">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={clsx(
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors',
          checked ? 'bg-accent' : 'bg-ink-3/40',
        )}
      >
        <span
          className={clsx(
            'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
            checked && 'translate-x-4',
          )}
        />
      </button>
    </label>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={clsx('animate-spin', className ?? 'h-4 w-4')} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** Icon that encodes the level by shape, so risk is never conveyed by colour alone. */
export function RiskIcon({ level, className }: { level: number | null | undefined; className?: string }) {
  const meta = levelMeta(level);
  const cls = clsx('shrink-0', className ?? 'h-3.5 w-3.5');
  const style = { color: meta?.text ?? 'var(--ink-3)' };
  if (level == null || level < 0) return <CircleAlert className={cls} style={style} aria-hidden />;
  if (level === 0) return <CircleCheck className={cls} style={style} aria-hidden />;
  if (level === 4) return <OctagonX className={cls} style={style} aria-hidden />;
  return <TriangleAlert className={cls} style={style} aria-hidden />;
}

export function RiskBadge({ level, size = 'md' }: { level: RiskLevelValue | -1 | null | undefined; size?: 'sm' | 'md' }) {
  const meta = levelMeta(level);
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap ring-1 ring-inset',
        size === 'md' ? 'px-2 py-0.5 text-xs' : 'px-1.5 py-px text-[11px]',
      )}
      style={{
        color: meta?.text ?? 'var(--ink-2)',
        backgroundColor: `${meta?.color ?? '#5c6670'}1f`,
        boxShadow: `inset 0 0 0 1px ${meta?.color ?? '#5c6670'}40`,
      }}
    >
      <RiskIcon level={level} className="h-3 w-3" />
      {meta?.label ?? 'No data'}
    </span>
  );
}

export function RouteBadge({ id, color, size = 'md' }: { id: string; color: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-md font-bold text-white',
        size === 'sm' && 'h-5 w-5 text-[11px]',
        size === 'md' && 'h-6 w-6 text-xs',
        size === 'lg' && 'h-8 w-8 text-sm',
      )}
      style={{ backgroundColor: color }}
      aria-label={`Route ${id}`}
    >
      {id}
    </span>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">{label}</div>
      <div className="tabular mt-0.5 truncate text-sm font-semibold text-ink">{value}</div>
      {sub && <div className="truncate text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

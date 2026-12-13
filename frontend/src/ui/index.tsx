// Keepwood UI kit: every control is drawn by us (no native select, date, checkbox, file or alert UI).
// Native <button>/<input> elements are kept only for semantics and keyboard support, fully restyled.
import {
  AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon, IconName } from "./icons";

export { Icon, Logo } from "./icons";
export type { IconName } from "./icons";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ------------------------------------------------------------------ buttons

type Variant = "primary" | "secondary" | "ghost" | "danger" | "outline";
type Size = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: IconName;
  iconRight?: IconName;
  block?: boolean;
}

export function Button({ variant = "secondary", size = "md", loading, icon, iconRight, block, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cx("kw-btn", `kw-btn--${variant}`, `kw-btn--${size}`, block && "kw-btn--block", className)}>
      {loading ? <Spinner size={size === "sm" ? 12 : 14} /> : icon && <Icon name={icon} size={size === "sm" ? 14 : 16} />}
      {children && <span className="kw-btn__label">{children}</span>}
      {iconRight && !loading && <Icon name={iconRight} size={size === "sm" ? 14 : 16} />}
    </button>
  );
}

export interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: Variant;
  size?: Size;
  icon?: IconName;
  iconRight?: IconName;
  block?: boolean;
}

export function LinkButton({ variant = "secondary", size = "md", icon, iconRight, block, className, children, ...rest }: LinkButtonProps) {
  return (
    <a {...rest} className={cx("kw-btn", `kw-btn--${variant}`, `kw-btn--${size}`, block && "kw-btn--block", className)}>
      {icon && <Icon name={icon} size={size === "sm" ? 14 : 16} />}
      {children && <span className="kw-btn__label">{children}</span>}
      {iconRight && <Icon name={iconRight} size={size === "sm" ? 14 : 16} />}
    </a>
  );
}

export function IconButton({ icon, label, size = "md", variant = "ghost", className, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: Size; variant?: Variant }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest}
      className={cx("kw-btn", "kw-iconbtn", `kw-btn--${variant}`, `kw-btn--${size}`, className)}>
      <Icon name={icon} size={size === "sm" ? 14 : 16} />
    </button>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="kw-spinner" style={{ width: size, height: size }} role="status" aria-label="Loading" />;
}

// ------------------------------------------------------------------ form fields

export function Field({ label, hint, error, children, htmlFor, className }: {
  label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string; className?: string;
}) {
  return (
    <div className={cx("kw-field", className)}>
      {label && <label className="kw-field__label" htmlFor={htmlFor}>{label}</label>}
      {children}
      {error ? <div className="kw-field__error"><Icon name="alertCircle" size={13} />{error}</div> : hint && <div className="kw-field__hint">{hint}</div>}
    </div>
  );
}

export function TextInput({ value, onChange, placeholder, icon, suffix, invalid, maxLength, id, autoFocus, mono, onEnter }: {
  value: string; onChange: (v: string) => void; placeholder?: string; icon?: IconName; suffix?: ReactNode; invalid?: boolean;
  maxLength?: number; id?: string; autoFocus?: boolean; mono?: boolean; onEnter?: () => void;
}) {
  return (
    <div className={cx("kw-input", invalid && "is-invalid")}>
      {icon && <Icon name={icon} size={15} className="kw-input__icon" />}
      <input id={id} className={cx("kw-input__el", mono && "mono")} value={value} placeholder={placeholder} maxLength={maxLength}
        autoFocus={autoFocus} spellCheck={false} aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onEnter?.()} />
      {suffix && <span className="kw-input__suffix">{suffix}</span>}
    </div>
  );
}

export function NumberInput({ value, onChange, min = 0, max = Infinity, step = 1, suffix, id, decimals = 2 }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; suffix?: ReactNode; id?: string; decimals?: number;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => { if (+text !== value) setText(String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const clamp = (v: number) => Math.min(max, Math.max(min, +v.toFixed(decimals)));
  const bump = (d: number) => onChange(clamp((Number.isFinite(+text) ? +text : value) + d));
  const invalid = text !== "" && (!Number.isFinite(+text) || +text < min || +text > max);
  return (
    <div className={cx("kw-input", "kw-number", invalid && "is-invalid")}>
      <input id={id} className="kw-input__el mono" inputMode="decimal" value={text} aria-invalid={invalid || undefined}
        onChange={(e) => {
          const t = e.target.value.replace(",", ".");
          if (!/^\d*\.?\d*$/.test(t)) return;
          setText(t);
          if (t !== "" && Number.isFinite(+t)) onChange(+t);
        }}
        onBlur={() => { const v = clamp(Number.isFinite(+text) && text !== "" ? +text : min); setText(String(v)); onChange(v); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); bump(step); }
          if (e.key === "ArrowDown") { e.preventDefault(); bump(-step); }
        }} />
      {suffix && <span className="kw-input__suffix">{suffix}</span>}
      <span className="kw-number__steps">
        <button type="button" tabIndex={-1} aria-label="Increase" onClick={() => bump(step)}><Icon name="plus" size={12} /></button>
        <button type="button" tabIndex={-1} aria-label="Decrease" onClick={() => bump(-step)}><Icon name="minus" size={12} /></button>
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ popover helper

function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  // Keep the popover inside its clipping box (the nearest scroll container, else the window):
  // align it to the trigger's right edge when it would overflow on the right, open upward when there is no room below.
  const [place, setPlace] = useState("");
  useLayoutEffect(() => {
    if (!open) { setPlace(""); return; }
    const el = root.current, pop = el?.querySelector<HTMLElement>(".kw-popover");
    if (!el || !pop) return;
    let clip = { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
        const r = a.getBoundingClientRect();
        clip = { left: Math.max(clip.left, r.left), right: Math.min(clip.right, r.right), top: Math.max(clip.top, r.top), bottom: Math.min(clip.bottom, r.bottom) };
        break;
      }
    }
    const t = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight, gap = 8;
    const end = t.left + w > clip.right - gap && t.right - w >= clip.left + gap;
    const up = t.bottom + 6 + h > window.innerHeight - gap && t.top - 6 - h >= Math.max(0, clip.top) + gap;
    setPlace(cx(end && "kw-popover--end", up && "kw-popover--up"));
  }, [open]);
  return { open, setOpen, root, place };
}

// ------------------------------------------------------------------ select

export interface Option<T extends string> { value: T; label: ReactNode; description?: ReactNode; icon?: ReactNode; disabled?: boolean }

export function Select<T extends string>({ value, options, onChange, id, placeholder = "Select…", disabled }: {
  value: T | ""; options: Option<T>[]; onChange: (v: T) => void; id?: string; placeholder?: string; disabled?: boolean;
}) {
  const { open, setOpen, root, place } = usePopover();
  const [active, setActive] = useState(0);
  const listId = useId();
  const cur = options.find((o) => o.value === value);
  useEffect(() => { if (open) setActive(Math.max(0, options.findIndex((o) => o.value === value))); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (o: Option<T>) => { if (!o.disabled) { onChange(o.value); setOpen(false); } };
  return (
    <div className="kw-select" ref={root}>
      <button type="button" id={id} className={cx("kw-input", "kw-select__trigger", open && "is-open")} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setOpen(true); return; }
          if (!open) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(options.length - 1, i + 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(options[active]); }
        }}>
        <span className="kw-select__value">
          {cur?.icon}
          {cur ? cur.label : <span className="kw-muted">{placeholder}</span>}
        </span>
        <Icon name="chevronDown" size={15} className="kw-select__chevron" />
      </button>
      {open && (
        <ul className={cx("kw-popover", "kw-listbox", place)} role="listbox" id={listId}>
          {options.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
              className={cx("kw-option", i === active && "is-active", o.value === value && "is-selected", o.disabled && "is-disabled")}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}>
              {o.icon}
              <span className="kw-option__text">
                <span>{o.label}</span>
                {o.description && <span className="kw-option__desc">{o.description}</span>}
              </span>
              {o.value === value && <Icon name="check" size={15} className="kw-option__check" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ date picker (ISO yyyy-mm-dd)

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Today's calendar date in the user's local timezone (YYYY-MM-DD). */
export function localTodayISO(): string {
  const n = new Date();
  return iso(n.getFullYear(), n.getMonth(), n.getDate());
}

/** Local timezone offset label, e.g. "UTC+7", "UTC-5", "UTC". */
export function localTzLabel(): string {
  const off = -new Date().getTimezoneOffset();
  if (off === 0) return "UTC";
  const sign = off > 0 ? "+" : "-";
  const abs = Math.abs(off);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m ? `UTC${sign}${h}:${pad(m)}` : `UTC${sign}${h}`;
}

export const fmtDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const [y, m, d] = s.split("-").map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
};

/** Inclusive calendar days between two YYYY-MM-DD dates. */
export function periodDays(start: string, end: string): number {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
}

/** Format an ISO-8601 timestamp in the user's local timezone. */
export function fmtDateTime(ts?: string | null, opts?: { seconds?: boolean; year?: boolean; tz?: boolean }): string {
  if (!ts) return "–";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const mon = MONTHS[d.getMonth()].slice(0, 3);
  const datePart = opts?.year === false ? `${d.getDate()} ${mon}` : `${d.getDate()} ${mon} ${d.getFullYear()}`;
  const timePart = opts?.seconds
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${datePart}, ${timePart}${opts?.tz ? ` ${localTzLabel()}` : ""}`;
}

/** Exact UTC timestamp for tooltips: "2026-12-13 08:16:04 UTC". */
export function fmtUtcDateTime(ts?: string | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

/** Short relative age ("just now", "5m ago", "2h ago", "3d ago"). */
export function fmtRelative(ts?: string | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 0) return fmtDateTime(ts, { year: false });
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return fmtDateTime(ts, { year: true });
}

/** Full calendar month range `monthsAgo` months before today (1 = last full month). */
export function monthRange(monthsAgo = 1): { start: string; end: string } {
  const n = new Date();
  const d0 = new Date(n.getFullYear(), n.getMonth() - monthsAgo, 1);
  const d1 = new Date(d0.getFullYear(), d0.getMonth() + 1, 0);
  return { start: iso(d0.getFullYear(), d0.getMonth(), 1), end: iso(d1.getFullYear(), d1.getMonth(), d1.getDate()) };
}

/** Rolling N-day range ending today in local time. */
export function rollingRange(days = 30): { start: string; end: string } {
  const n = new Date();
  const d0 = new Date(n.getFullYear(), n.getMonth(), n.getDate() - (days - 1));
  return { start: iso(d0.getFullYear(), d0.getMonth(), d0.getDate()), end: iso(n.getFullYear(), n.getMonth(), n.getDate()) };
}

export function Timestamp({ value, seconds, year = true, tz, relative }: {
  value?: string | null; seconds?: boolean; year?: boolean; tz?: boolean; relative?: boolean;
}) {
  if (!value) return <span className="kw-muted">–</span>;
  const fullLocal = fmtDateTime(value, { seconds: true, year: true, tz: true });
  const utc = fmtUtcDateTime(value);
  const text = relative ? fmtRelative(value) : fmtDateTime(value, { seconds, year, tz });
  return <time dateTime={value} title={`${fullLocal} · ${utc}`}>{text}</time>;
}

export function DatePicker({ value, onChange, min = "2018-01-01", max, id }: {
  value: string; onChange: (v: string) => void; min?: string; max?: string; id?: string;
}) {
  const { open, setOpen, root, place } = usePopover();
  const today = localTodayISO();
  const maxD = max ?? today;
  const [y0, m0] = (value || today).split("-").map(Number);
  const [view, setView] = useState({ y: y0, m: m0 - 1 });
  useEffect(() => { if (open) { const [y, m] = (value || today).split("-").map(Number); setView({ y, m: m - 1 }); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = new Date(Date.UTC(view.y, view.m, 1)).getUTCDay();
  const lead = (first + 6) % 7; // weeks start on Monday
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const shift = (d: number) => setView((v) => { const t = v.m + d; return { y: v.y + Math.floor(t / 12), m: ((t % 12) + 12) % 12 }; });
  const canPrev = iso(view.y, view.m, 1) > min;
  const canNext = iso(view.y, view.m, days) < maxD;
  return (
    <div className="kw-select kw-date" ref={root}>
      <button type="button" id={id} className={cx("kw-input", "kw-select__trigger", open && "is-open")} aria-haspopup="dialog"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="kw-select__value"><Icon name="calendar" size={15} className="kw-muted" />{value ? fmtDate(value) : "Pick a date"}</span>
        <Icon name="chevronDown" size={15} className="kw-select__chevron" />
      </button>
      {open && (
        <div className={cx("kw-popover", "kw-cal", place)} role="dialog" aria-label="Choose date">
          <div className="kw-cal__head">
            <IconButton icon="chevronLeft" label="Previous month" size="sm" disabled={!canPrev} onClick={() => shift(-1)} />
            <span className="kw-cal__title">{MONTHS[view.m]} {view.y}</span>
            <IconButton icon="chevronRight" label="Next month" size="sm" disabled={!canNext} onClick={() => shift(1)} />
          </div>
          <div className="kw-cal__grid">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="kw-cal__dow">{d}</span>)}
            {cells.map((d, i) => {
              if (!d) return <span key={i} />;
              const s = iso(view.y, view.m, d);
              const off = s < min || s > maxD;
              return (
                <button key={i} type="button" disabled={off}
                  className={cx("kw-cal__day", s === value && "is-selected", s === today && "is-today")}
                  onClick={() => { onChange(s); setOpen(false); }}>{d}</button>
              );
            })}
          </div>
          <div className="kw-cal__foot">
            <div className="kw-cal__years">
              {[-1, 1].map((d) => (
                <button key={d} type="button" className="kw-chip" disabled={iso(view.y + d, view.m, 1) < min.slice(0, 8) + "01" || iso(view.y + d, view.m, 1) > maxD}
                  onClick={() => setView((v) => ({ ...v, y: v.y + d }))}>{d < 0 ? `← ${view.y - 1}` : `${view.y + 1} →`}</button>
              ))}
            </div>
            <button type="button" className="kw-chip" disabled={today < min || today > maxD} onClick={() => { onChange(today); setOpen(false); }}>Today</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ switch, tabs, chips

export function Switch({ checked, onChange, label, description, id }: {
  checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; id?: string;
}) {
  return (
    <button type="button" role="switch" id={id} aria-checked={checked} className={cx("kw-switch", checked && "is-on")} onClick={() => onChange(!checked)}>
      <span className="kw-switch__track"><span className="kw-switch__thumb" /></span>
      <span className="kw-switch__text">
        <span>{label}</span>
        {description && <span className="kw-switch__desc">{description}</span>}
      </span>
    </button>
  );
}

export function Tabs<T extends string>({ value, items, onChange }: {
  value: T; items: { value: T; label: ReactNode; count?: number; icon?: IconName }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="kw-tabs" role="tablist">
      {items.map((it) => (
        <button key={it.value} type="button" role="tab" aria-selected={it.value === value}
          className={cx("kw-tab", it.value === value && "is-active")} onClick={() => onChange(it.value)}>
          {it.icon && <Icon name={it.icon} size={14} />}
          {it.label}
          {it.count != null && <span className="kw-tab__count">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ value, items, onChange }: {
  value: T; items: { value: T; label: ReactNode }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="kw-segmented" role="radiogroup">
      {items.map((it) => (
        <button key={it.value} type="button" role="radio" aria-checked={it.value === value}
          className={cx("kw-segmented__item", it.value === value && "is-active")} onClick={() => onChange(it.value)}>{it.label}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ status

export type Tone = "success" | "danger" | "warning" | "info" | "neutral" | "accent";

export function Badge({ tone = "neutral", dot, pulse, icon, children, className }: {
  tone?: Tone; dot?: boolean; pulse?: boolean; icon?: IconName; children: ReactNode; className?: string;
}) {
  return (
    <span className={cx("kw-badge", `kw-badge--${tone}`, pulse && "is-pulse", className)}>
      {dot && <span className="kw-badge__dot" />}
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

export function StatusDot({ tone = "neutral", pulse }: { tone?: Tone; pulse?: boolean }) {
  return <span className={cx("kw-dot", `kw-dot--${tone}`, pulse && "is-pulse")} aria-hidden="true" />;
}

const ALERT_ICON: Record<Tone, IconName> = {
  success: "checkCircle", danger: "alertCircle", warning: "alert", info: "info", neutral: "info", accent: "info",
};

export function Alert({ tone = "info", title, children, onClose, action, className }: {
  tone?: Tone; title?: ReactNode; children?: ReactNode; onClose?: () => void; action?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("kw-alert", `kw-alert--${tone}`, className)} role={tone === "danger" ? "alert" : "status"}>
      <Icon name={ALERT_ICON[tone]} size={16} className="kw-alert__icon" />
      <div className="kw-alert__body">
        {title && <div className="kw-alert__title">{title}</div>}
        {children && <div className="kw-alert__text">{children}</div>}
        {action && <div className="kw-alert__action">{action}</div>}
      </div>
      {onClose && <IconButton icon="x" label="Dismiss" size="sm" onClick={onClose} className="kw-alert__close" />}
    </div>
  );
}

// ------------------------------------------------------------------ toasts

interface ToastItem { id: number; tone: Tone; title: ReactNode; text?: ReactNode; sticky?: boolean }
const ToastCtx = createContext<(t: Omit<ToastItem, "id">) => number>(() => 0);
const ToastDismissCtx = createContext<(id: number) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);
export const useDismissToast = () => useContext(ToastDismissCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((x) => x.filter((t) => t.id !== id)), []);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const id = ++seq.current;
    setItems((x) => [...x.slice(-3), { ...t, id }]);
    if (!t.sticky) setTimeout(() => dismiss(id), 4500);
    return id;
  }, [dismiss]);
  return (
    <ToastCtx.Provider value={push}>
      <ToastDismissCtx.Provider value={dismiss}>
        {children}
        {createPortal(
          <div className="kw-toasts" aria-live="polite">
            {items.map((t) => (
              <Alert key={t.id} tone={t.tone} title={t.title} onClose={() => dismiss(t.id)} className="kw-toast">{t.text}</Alert>
            ))}
          </div>,
          document.body,
        )}
      </ToastDismissCtx.Provider>
    </ToastCtx.Provider>
  );
}

// ------------------------------------------------------------------ surfaces

export function Card({ title, icon, actions, children, className, onClick, tone, subtitle }: {
  title?: ReactNode; icon?: IconName; actions?: ReactNode; children?: ReactNode; className?: string; onClick?: () => void;
  tone?: Tone; subtitle?: ReactNode;
}) {
  return (
    <section className={cx("kw-card", onClick && "is-clickable", tone && `kw-card--${tone}`, className)} onClick={onClick}
      tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onClick()) : undefined}>
      {(title || actions) && (
        <header className="kw-card__head">
          <div className="kw-card__title">
            {icon && <span className="kw-card__icon"><Icon name={icon} size={15} /></span>}
            <div>
              {title && <div>{title}</div>}
              {subtitle && <div className="kw-card__subtitle">{subtitle}</div>}
            </div>
          </div>
          {actions && <div className="kw-card__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, unit, tone, sub }: { label: ReactNode; value: ReactNode; unit?: ReactNode; tone?: Tone; sub?: ReactNode }) {
  return (
    <div className={cx("kw-stat", tone && `kw-stat--${tone}`)}>
      <span className="kw-stat__label">{label}</span>
      <span className="kw-stat__value">{value}{unit && <small>{unit}</small>}</span>
      {sub && <span className="kw-stat__sub">{sub}</span>}
    </div>
  );
}

export function KV({ items }: { items: ([ReactNode, ReactNode] | false | null | undefined)[] }) {
  return (
    <dl className="kw-kv">
      {items.filter(Boolean).map((it, i) => {
        const [k, v] = it as [ReactNode, ReactNode];
        return <div key={i} className="kw-kv__row"><dt>{k}</dt><dd>{v}</dd></div>;
      })}
    </dl>
  );
}

export function Empty({ icon = "layers", title, children }: { icon?: IconName; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="kw-empty">
      <span className="kw-empty__icon"><Icon name={icon} size={18} /></span>
      <div className="kw-empty__title">{title}</div>
      {children && <div className="kw-empty__text">{children}</div>}
    </div>
  );
}

export function Skeleton({ h = 14, w = "100%" }: { h?: number; w?: number | string }) {
  return <span className="kw-skeleton" style={{ height: h, width: w }} />;
}

export function LoadingBlock({ lines = 4 }: { lines?: number }) {
  return (
    <div className="kw-loading">
      <Skeleton h={12} w="40%" />
      <Skeleton h={22} w="75%" />
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} h={56} />)}
    </div>
  );
}

// ------------------------------------------------------------------ hashes, copy, explorer links

export const shortHash = (h: string, n = 6) => (h && h.length > 2 * n + 3 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <IconButton icon={done ? "check" : "copy"} label={done ? "Copied" : label} size="sm" className={cx("kw-copy", done && "is-done")}
      onClick={async (e) => {
        e.stopPropagation();
        try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); }
        catch { toast({ tone: "warning", title: "Copy failed", text: "Your browser blocked clipboard access." }); }
      }} />
  );
}

export function Hash({ value, href, n = 6, copy = true }: { value: string; href?: string; n?: number; copy?: boolean }) {
  if (!value) return <span className="kw-muted">–</span>;
  return (
    <span className="kw-hash">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="kw-hash__text" onClick={(e) => e.stopPropagation()} title={value}>
          {shortHash(value, n)}<Icon name="arrowUpRight" size={12} />
        </a>
      ) : <span className="kw-hash__text" title={value}>{shortHash(value, n)}</span>}
      {copy && <CopyButton text={value} label="Copy full value" />}
    </span>
  );
}

// ------------------------------------------------------------------ file picker

export function FileButton({ accept, onFile, children, icon = "upload", variant = "outline", size = "md" }: {
  accept?: string; onFile: (f: File) => void; children: ReactNode; icon?: IconName; variant?: Variant; size?: Size;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant={variant} size={size} icon={icon} onClick={() => ref.current?.click()}>{children}</Button>
      <input ref={ref} type="file" accept={accept} hidden onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) onFile(f);
        e.target.value = "";
      }} />
    </>
  );
}

// ------------------------------------------------------------------ modal

export function Modal({ open, onClose, title, eyebrow, children, footer, width = 560 }: {
  open: boolean; onClose: () => void; title: ReactNode; eyebrow?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    (box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>("button"))?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && box.current) {
        const f = box.current.querySelectorAll<HTMLElement>("button, a[href], input, [tabindex]:not([tabindex='-1'])");
        if (!f.length) return;
        const a = f[0], b = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
        else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); prev?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="kw-modal__backdrop" onMouseDown={onClose}>
      <div ref={box} className="kw-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}>
        <header className="kw-modal__head">
          <div>
            {eyebrow && <div className="kw-eyebrow">{eyebrow}</div>}
            <h2 id={titleId} className="kw-modal__title">{title}</h2>
          </div>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </header>
        <div className="kw-modal__body">{children}</div>
        {footer && <footer className="kw-modal__foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ progress

export function Segments({ total, done, tone = "accent", label }: { total: number; done: number; tone?: Tone; label?: string }) {
  const cells = useMemo(() => Array.from({ length: total }, (_, i) => i < done), [total, done]);
  return (
    <div className={cx("kw-segments", `kw-segments--${tone}`)} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={label}>
      {cells.map((on, i) => <span key={i} className={on ? "is-on" : ""} />)}
    </div>
  );
}

// ---------------------------------------------------------------- pagination

/** Page numbers to show: first, last, current ±1, with gaps as null. */
function pageList(count: number, cur: number): (number | null)[] {
  const keep = new Set([0, count - 1, cur - 1, cur, cur + 1].filter((n) => n >= 0 && n < count));
  const out: (number | null)[] = [];
  [...keep].sort((a, b) => a - b).forEach((n, i, arr) => {
    if (i > 0 && n - arr[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

/** Server-side pagination: page is zero-based. Hidden when everything fits on one page. */
export function Pagination({ page, pageSize, total, onChange, busy }: {
  page: number; pageSize: number; total: number; onChange: (page: number) => void; busy?: boolean;
}) {
  const count = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  return (
    <nav className="kw-pager" aria-label="Pagination">
      <span className="kw-pager__info">{from}–{to} <span>of {total}</span></span>
      <span className="kw-pager__pages">
        <IconButton icon="chevronLeft" label="Previous page" size="sm" disabled={page === 0 || busy} onClick={() => onChange(page - 1)} />
        {pageList(count, page).map((n, i) => n === null
          ? <span key={`g${i}`} className="kw-pager__gap">…</span>
          : <button key={n} type="button" className={cx("kw-pager__num", n === page && "is-current")} aria-current={n === page ? "page" : undefined}
              disabled={busy} onClick={() => n !== page && onChange(n)}>{n + 1}</button>)}
        <IconButton icon="chevronRight" label="Next page" size="sm" disabled={page >= count - 1 || busy} onClick={() => onChange(page + 1)} />
      </span>
    </nav>
  );
}

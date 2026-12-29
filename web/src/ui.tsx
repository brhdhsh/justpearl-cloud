import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export type IconName =
  | 'dashboard'
  | 'accounts'
  | 'microsoft'
  | 'connections'
  | 'pairing'
  | 'settings'
  | 'security'
  | 'admin'
  | 'docs'
  | 'logout'
  | 'copy'
  | 'check'
  | 'refresh'
  | 'trash'
  | 'plus'
  | 'external'
  | 'menu'
  | 'close'
  | 'alert'
  | 'clock'
  | 'shield'
  | 'key'
  | 'link'
  | 'download'
  | 'pearl';

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'dashboard':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
          <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
          <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
          <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
        </svg>
      );
    case 'accounts':
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 19c.6-3.1 2.8-4.8 5.5-4.8s4.9 1.7 5.5 4.8" />
          <path d="M16 5.2a3 3 0 0 1 0 5.6M17.5 14.6c1.7.6 2.7 2 3 4.4" />
        </svg>
      );
    case 'microsoft':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="8" height="8" rx="1.2" />
          <rect x="13" y="3" width="8" height="8" rx="1.2" />
          <rect x="3" y="13" width="8" height="8" rx="1.2" />
          <rect x="13" y="13" width="8" height="8" rx="1.2" />
        </svg>
      );
    case 'connections':
      return (
        <svg {...common}>
          <path d="M2.5 9.5a14 14 0 0 1 19 0" />
          <path d="M5.8 13a9.4 9.4 0 0 1 12.4 0" />
          <path d="M9 16.4a4.8 4.8 0 0 1 6 0" />
          <circle cx="12" cy="19.4" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'pairing':
      return (
        <svg {...common}>
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
          <circle cx="15" cy="7" r="2.2" />
          <circle cx="9" cy="17" r="2.2" />
        </svg>
      );
    case 'security':
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3 4.5 6v5.5c0 4.3 3 7.6 7.5 9.5 4.5-1.9 7.5-5.2 7.5-9.5V6L12 3Z" />
          <path d="m9 12 2.2 2.2L15.2 10" />
        </svg>
      );
    case 'admin':
      return (
        <svg {...common}>
          <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
          <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5" />
        </svg>
      );
    case 'docs':
      return (
        <svg {...common}>
          <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v16H6.5A1.5 1.5 0 0 0 5 20.5v-16Z" />
          <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-2M9 7.5h6M9 11h5" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...common}>
          <path d="M10 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20H10" />
          <path d="M15 8l4 4-4 4M19 12H9.5" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.2" />
          <path d="M15.5 5.5A2.5 2.5 0 0 0 13 3H6a2.5 2.5 0 0 0-2.5 2.5V13A2.5 2.5 0 0 0 6 15.5" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M20 11a8 8 0 0 0-14.7-3.6L4 9M4 4.5V9h4.5M4 13a8 8 0 0 0 14.7 3.6L20 15M20 19.5V15h-4.5" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.8 12a1.8 1.8 0 0 0 1.8 1.7h5.8a1.8 1.8 0 0 0 1.8-1.7l.8-12M10 11v6M14 11v6" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case 'external':
      return (
        <svg {...common}>
          <path d="M14 4h6v6M20 4l-9 9M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
        </svg>
      );
    case 'menu':
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...common}>
          <path d="M12 4 2.8 19.5h18.4L12 4Z" />
          <path d="M12 10v4.5M12 17.2v.3" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case 'key':
      return (
        <svg {...common}>
          <circle cx="8" cy="15" r="4" />
          <path d="m11 12 8.5-8.5M16 7l2.5 2.5M13.5 9.5 16 12" />
        </svg>
      );
    case 'link':
      return (
        <svg {...common}>
          <path d="M9 15l6-6M8 7H6a5 5 0 0 0 0 10h2M16 7h2a5 5 0 0 1 0 10h-2" />
        </svg>
      );
    case 'download':
      return (
        <svg {...common}>
          <path d="M12 4v11M7.5 11 12 15.5 16.5 11M4.5 19.5h15" />
        </svg>
      );
    case 'pearl':
      return (
        <svg {...common}>
          <circle cx="12" cy="13" r="7" />
          <path d="M8.5 10.5c1.5 1 5.5 1 7 0" />
          <circle cx="9.3" cy="11.3" r="1.4" fill="currentColor" stroke="none" opacity="0.5" />
        </svg>
      );
    default:
      return null;
  }
}

type Tone = 'green' | 'blue' | 'amber' | 'red' | 'gray' | 'violet';

export function Dot({ tone = 'gray', pulse = false }: { tone?: Tone; pulse?: boolean }) {
  return <span className={cx('dot', `dot-${tone}`, pulse && 'dot-pulse')} aria-hidden />;
}

export function Badge({ tone = 'gray', children, dot = false }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx('badge', `badge-${tone}`)}>
      {dot && <span className={cx('dot', `dot-${tone}`)} aria-hidden />}
      {children}
    </span>
  );
}

export function Card({ children, className, tone }: { children: ReactNode; className?: string; tone?: 'accent' | 'danger' }) {
  return <section className={cx('card', tone === 'accent' && 'card-accent', tone === 'danger' && 'card-danger', className)}>{children}</section>;
}

export function CardHeader({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="card-header">
      <div>
        <h2 className="card-title">{title}</h2>
        {sub && <p className="card-sub">{sub}</p>}
      </div>
      {right && <div className="card-header-right">{right}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner-wrap" role="status">
      <span className="spinner" aria-hidden />
      {label && <span>{label}</span>}
    </span>
  );
}

export function EmptyState({ icon = 'pearl', title, text, action }: { icon?: IconName; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={26} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Meter({ value, max, tone }: { value: number; max: number; tone?: 'warn' | 'good' }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const autoTone = tone ?? (pct > 85 ? 'warn' : 'good');
  return (
    <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx('meter-fill', autoTone === 'warn' && 'meter-warn')} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function CopyButton({ value, label = 'Copy', className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        /* ignore */
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1800);
  };
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return (
    <button type="button" className={cx('btn btn-sm', className)} onClick={() => void copy()}>
      <Icon name={copied ? 'check' : 'copy'} size={15} />
      {copied ? 'Copied' : label}
    </button>
  );
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface ConfirmButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  onConfirm: () => Promise<void> | void;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

export function ConfirmButton({ onConfirm, title, message, confirmLabel = 'Confirm', danger, children, className, disabled, ...rest }: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (err) {
      // Keep the dialog open and show the reason here, so validation and API errors are never hidden.
      setError(err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className={cx('btn btn-sm', danger && 'btn-danger', className)} onClick={() => { setError(null); setOpen(true); }} disabled={disabled || busy} {...rest}>
        {children}
      </button>
      {open && (
        <Modal title={title} onClose={close}>
          <div className="modal-body">
            {message}
            {error && <div className="form-error" role="alert">{error}</div>}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
            <button type="button" className={cx('btn', danger ? 'btn-danger-solid' : 'btn-primary')} onClick={() => void run()} disabled={busy}>
              {busy ? <Spinner /> : null}
              {confirmLabel}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

// ---------- Toasts ----------

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const ToastContext = createContext<(message: string, kind?: ToastKind) => void>(() => undefined);

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const push = useCallback((message: string, kind: ToastKind = 'info') => {
    counter.current += 1;
    const id = counter.current;
    setItems((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), 5000);
  }, []);
  const value = useMemo(() => push, [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx('toast', `toast-${t.kind}`)}>
            <Icon name={t.kind === 'success' ? 'check' : t.kind === 'error' ? 'alert' : 'pearl'} size={16} />
            <span>{t.message}</span>
            <button type="button" className="toast-close" onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

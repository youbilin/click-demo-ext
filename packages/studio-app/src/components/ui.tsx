import { cloneElement, isValidElement, useEffect, useId, useRef } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { Icon } from './Icon';
export function IconButton({ icon, label, onClick, disabled = false, active = false }: { icon: string; label: string; onClick: () => void; disabled?: boolean; active?: boolean }) { return <button type="button" className={`icon-button${active ? ' active' : ''}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon name={icon}/></button>; }
export function Segmented({ value, options, onChange, label }: { value: string; options: { id: string; label: string }[]; onChange: (id: string) => void; label: string }) { return <div className="segmented" role="group" aria-label={label}>{options.map((option) => <button type="button" key={option.id} onClick={() => onChange(option.id)} aria-pressed={value === option.id} className={value === option.id ? 'selected' : ''}>{option.label}</button>)}</div>; }
export function Modal({ title, open, onClose, children, wide = false }: { title: string; open: boolean; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    if (!open) return; const previous = document.activeElement as HTMLElement;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
      if (event.key === 'Tab') { const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,a[href]') || []); const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
    };
    const focus = requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[autofocus],input,textarea') || panel.current?.querySelector<HTMLElement>('button'))?.focus()); document.addEventListener('keydown', key);
    return () => { cancelAnimationFrame(focus); document.removeEventListener('keydown', key); previous?.focus(); };
  }, [open]);
  return <AnimatePresence>{open ? <m.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <m.div ref={panel} role="dialog" aria-modal="true" aria-label={title} className={`modal${wide ? ' wide' : ''}`} initial={{ opacity: 0, y: 12, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }}><header><h2>{title}</h2><IconButton icon="close" label="关闭" onClick={onClose}/></header>{children}</m.div>
  </m.div> : null}</AnimatePresence>;
}
export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  const id = useId(), control = isValidElement<{ id?: string; 'aria-labelledby'?: string; 'aria-describedby'?: string }>(children) && typeof children.type === 'string' && ['input', 'textarea', 'select'].includes(children.type);
  return <div className="field">{control ? <label id={`${id}-label`} htmlFor={children.props.id || id}>{label}</label> : <span id={`${id}-label`}>{label}</span>}{control ? cloneElement(children, { id: children.props.id || id, 'aria-labelledby': `${id}-label`, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) }) : children}{hint ? <small id={`${id}-hint`}>{hint}</small> : null}</div>;
}

import { useEffect, useRef, useState } from 'react';
import './branch-picker.css';

export function BranchPicker({ branches, selected, disabled, onChange }: { branches: string[]; selected: string[]; disabled: boolean; onChange: (branches: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <div ref={root} className="branch-picker" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <span id="branch-label">Rama</span>
    <button ref={trigger} type="button" className="branch-trigger" aria-label="Rama" aria-expanded={open} aria-controls="branch-options" disabled={disabled} onClick={() => setOpen(value => !value)}><span>{!selected.length ? 'Todas las ramas' : selected.length === 1 ? selected[0] : `${selected.length} ramas`}</span><span aria-hidden="true">▾</span></button>
    {open && <div id="branch-options" className="branch-options" role="group" aria-label="Seleccionar ramas">
      <label><input type="checkbox" checked={!selected.length} onChange={() => onChange([])} />Todas las ramas</label>
      {branches.map(branch => <label key={branch}><input type="checkbox" checked={selected.includes(branch)} onChange={event => onChange(event.target.checked ? [...selected, branch] : selected.filter(name => name !== branch))} /><span>{branch}</span></label>)}
    </div>}
  </div>;
}

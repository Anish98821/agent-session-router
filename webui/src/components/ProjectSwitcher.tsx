import { useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown, FolderGit2 } from 'lucide-react';
import type { ProjectGroup } from '@/lib/grouping';
import { basename, truncateMiddle } from '@/lib/paths';
import { cn } from '@/lib/utils';

/** The sentinel for "don't scope to one project". Exported so callers compare
 * against it rather than re-spelling `null` and drifting on what empty means. */
export const ALL_PROJECTS = null;
export type SelectedProject = string | null;

interface Props {
  projects: ProjectGroup[];
  /** `null` means every project, which is also the value the rail reads to
   * decide between the grouped list and a flat one. */
  selected: SelectedProject;
  onSelect: (root: SelectedProject) => void;
  totalSessions: number;
  /** Rendered as a SIBLING of the switcher button, never inside it — a
   * `<button>` nested in a `<button>` is invalid HTML and browsers resolve it
   * unpredictably. Same rule as the project group headers this replaces. */
  trailing?: React.ReactNode;
}

/**
 * Picks which project the rail is showing.
 *
 * A popover rather than a native `<select>`: each row carries a name, a path
 * and two counts, and an `<option>` can hold exactly one string. It is a plain
 * `<details>`-free implementation over a button and an absolutely positioned
 * list, because the one shadcn primitive that would fit (Popover) is not
 * installed and this needs no portal — the rail is already the top layer on
 * mobile.
 *
 * Deliberately NOT in the topbar. CLAUDE.md reserves that space for the
 * instance/host switcher, and the two would read as the same kind of control
 * while meaning very different things: one picks *which router*, the other
 * picks what this router's rail is filtered to.
 */
export function ProjectSwitcher({
  projects,
  selected,
  onSelect,
  totalSessions,
  trailing,
}: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Every falsy spelling means "all projects", collapsed here so no call site
  // has to know whether the absent case arrives as null, undefined or ''. The
  // failure it prevents is not hypothetical: `undefined` compared unequal to
  // the null sentinel, so an unset prop read as "a project is selected" and
  // the recovery effect below fired against a callback that wasn't there.
  const scope: SelectedProject = selected || ALL_PROJECTS;
  const current = scope === ALL_PROJECTS ? undefined : projects.find((p) => p.root === scope);

  // A scoped project can be absent from `projects` for two reasons that look
  // identical from here: its last session was removed, or the rail's status
  // filter excluded every session in it. So the scope is deliberately NOT
  // auto-reset — doing that would silently discard the operator's choice every
  // time they filtered by a status the project happens not to have. Instead the
  // switcher keeps naming it (from the path, since there is no group to ask)
  // and the rail renders an empty state carrying the way back.

  // Close on an outside click or Escape. Without the first, the list stays up
  // while you interact with the rail behind it and covers the rows you just
  // asked to see.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Named from the path when there is no group to ask, so a scope whose
  // sessions are currently filtered out still reads as itself rather than
  // silently relabelling as "All projects" — which would say the opposite of
  // what the rail below is doing.
  const label =
    scope === ALL_PROJECTS ? 'All projects' : (current?.name ?? basename(scope as string));
  const count = scope === ALL_PROJECTS ? totalSessions : (current?.sessions.length ?? 0);
  const active =
    scope === ALL_PROJECTS
      ? projects.reduce((sum, p) => sum + p.activeCount, 0)
      : (current?.activeCount ?? 0);

  return (
    <div ref={containerRef} className="relative shrink-0 border-b border-border">
      <div className="flex items-center pr-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`Project: ${label}. Switch project`}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left hover:bg-accent/50',
            // The rail is a drawer on a phone and this is its first control;
            // a 44px-ish target is the difference between tapping it and
            // tapping the row underneath.
            'max-sm:py-3',
            open && 'bg-accent/50',
          )}
        >
          <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{label}</span>
            <span className="block text-[10px] tabular-nums text-muted-foreground">
              {active > 0 ? `${active} active · ${count} total` : `${count} total`}
            </span>
          </span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
        {trailing}
      </div>

      {open && (
        <ul
          role="listbox"
          aria-label="Projects"
          className={cn(
            'absolute inset-x-0 top-full z-30 max-h-72 overflow-y-auto',
            'border-b border-border bg-popover shadow-lg',
          )}
        >
          <ProjectOption
            label="All projects"
            hint={`${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`}
            total={totalSessions}
            active={projects.reduce((sum, p) => sum + p.activeCount, 0)}
            errors={projects.reduce((sum, p) => sum + p.errorCount, 0)}
            selected={scope === ALL_PROJECTS}
            onSelect={() => {
              onSelect(ALL_PROJECTS);
              setOpen(false);
            }}
          />
          {projects.map((project) => (
            <ProjectOption
              key={project.root}
              label={project.name}
              hint={truncateMiddle(project.root, 38)}
              title={project.root}
              total={project.sessions.length}
              active={project.activeCount}
              errors={project.errorCount}
              selected={project.root === scope}
              onSelect={() => {
                onSelect(project.root);
                setOpen(false);
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectOption({
  label,
  hint,
  title,
  total,
  active,
  errors,
  selected,
  onSelect,
}: {
  label: string;
  hint: string;
  title?: string;
  total: number;
  active: number;
  errors: number;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li role="option" aria-selected={selected}>
      <button
        type="button"
        onClick={onSelect}
        title={title}
        className={cn(
          'flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left',
          'hover:bg-accent/60 max-sm:py-3',
          selected && 'bg-accent',
        )}
      >
        <Check
          aria-hidden
          className={cn('size-3.5 shrink-0', selected ? 'text-foreground' : 'text-transparent')}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{label}</span>
          <span className="block truncate font-sans text-[10px] text-muted-foreground">{hint}</span>
        </span>
        {/* Counts, not a status hue: this list is chrome. The one exception is
            an error count, which is the thing you would want to chase into a
            project — and it still carries the word, never the colour alone. */}
        <span className="shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
          <span className="block">{active > 0 ? `${active} active` : `${total}`}</span>
          {errors > 0 && <span className="block text-signal-error">{errors} error</span>}
        </span>
      </button>
    </li>
  );
}

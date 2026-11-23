import { useEffect, useState } from 'react';
import { FolderOpen, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { createSession } from '@/api';
import type { AgentType, SessionRecord } from '@/api';
import { AgentIcon } from '@/components/AgentIcon';
import { BrowseDialog } from '@/components/BrowseDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { basename } from '@/lib/paths';

function parseMetadata(text: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    metadata[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return metadata;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (record: SessionRecord) => void;
  /** Prefilled working directory, set when the dialog is opened from a
   * project's "+" so spawning into a project you are already looking at costs
   * one click instead of a trip through the folder picker. */
  defaultWorkDir?: string;
}

export function NewSessionDialog({ open, onClose, onCreated, defaultWorkDir }: Props) {
  const [agentType, setAgentType] = useState<AgentType>('claude');
  const [workDir, setWorkDir] = useState('');
  const [name, setName] = useState('');
  const [metadata, setMetadata] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [browseOpen, setBrowseOpen] = useState(false);

  // Creating a session spawns a real pty-backed CLI process, so POST /sessions
  // can take several seconds. Without feedback the dialog looks frozen and it's
  // easy to hammer Create and spawn duplicates — so lock the whole flow while
  // one is in flight.
  const [creating, setCreating] = useState(false);

  // Reset on open, so a previous attempt never leaks into the next one. The
  // prefill is part of that reset rather than a separate effect: opening the
  // dialog from a project must not inherit the last dialog's directory.
  useEffect(() => {
    if (!open) return;
    setAgentType('claude');
    setWorkDir(defaultWorkDir ?? '');
    setName('');
    setMetadata('');
    setError(null);
  }, [open, defaultWorkDir]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (creating) return;
    if (!workDir.trim()) {
      setError('Pick a working directory first.');
      return;
    }
    setError(null);
    setCreating(true);
    try {
      // POST /sessions returns as soon as the record exists, in `starting`.
      // Only synchronous rejections (validation, unimplemented adapter) land in
      // the catch below; a failure to actually spawn the agent arrives later as
      // status `error` + lastError on the session itself, shown in the detail
      // pane — so the dialog never has to sit open waiting on a spawn.
      const record = await createSession({
        agentType,
        workDir: workDir.trim(),
        // Omitted rather than sent empty, so an untouched field is indistinguishable
        // from one that was never there — the server treats both as unnamed anyway.
        name: name.trim() || undefined,
        metadata: parseMetadata(metadata),
      });
      toast.success('Session starting');
      onCreated(record);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      // Always re-enable, including on the success path — the dialog is reused
      // for the next create and would otherwise open fully disabled.
      setCreating(false);
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // Escape/outside-click must not close mid-spawn: the process is
          // already starting and there is no cancel endpoint.
          if (!next && !creating) onClose();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New session</DialogTitle>
            <DialogDescription className="sr-only">
              Start an agent in a folder and get a webhook endpoint for it.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="agentType">Agent</Label>
              <Select
                required
                disabled={creating}
                value={agentType}
                onValueChange={(v) => setAgentType(v as AgentType)}
              >
                <SelectTrigger id="agentType" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="claude">
                    <AgentIcon agentType="claude" className="size-3.5" />
                    Claude Code
                  </SelectItem>
                  <SelectItem value="codex" disabled>
                    Codex
                    <span className="text-xs text-muted-foreground">soon</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="workDir">Working directory</Label>
              <div className="flex gap-2">
                <Input
                  id="workDir"
                  name="workDir"
                  placeholder="C:\path\to\project"
                  required
                  disabled={creating}
                  value={workDir}
                  onChange={(e) => setWorkDir(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0 gap-1.5"
                  disabled={creating}
                  onClick={() => setBrowseOpen(true)}
                >
                  <FolderOpen className="size-3.5" />
                  Browse
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="name">
                Name{' '}
                <span className="font-sans font-normal text-muted-foreground">optional</span>
              </Label>
              <Input
                id="name"
                name="name"
                // The placeholder is the label this session would get if left
                // blank, so the field explains the fallback instead of
                // documenting it somewhere nobody reads.
                placeholder={workDir.trim() ? basename(workDir.trim()) : 'What is this session for?'}
                maxLength={80}
                disabled={creating}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="metadata">
                Metadata{' '}
                <span className="font-sans font-normal text-muted-foreground">optional</span>
              </Label>
              <Textarea
                id="metadata"
                name="metadata"
                rows={3}
                placeholder={'owner=anish\nenv=dev'}
                disabled={creating}
                value={metadata}
                onChange={(e) => setMetadata(e.target.value)}
                className="text-xs"
              />
            </div>

            {error && <p className="font-sans text-xs text-signal-error">{error}</p>}

            <DialogFooter>
              <Button type="button" variant="outline" disabled={creating} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating} className="gap-1.5">
                {creating && <Loader2 className="size-3.5 animate-spin" />}
                {creating ? 'Creating' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <BrowseDialog
        open={browseOpen}
        initialPath={workDir}
        onCancel={() => setBrowseOpen(false)}
        onChoose={(path) => {
          setWorkDir(path);
          setBrowseOpen(false);
        }}
      />
    </>
  );
}

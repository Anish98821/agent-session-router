import { resolveAuthPolicy, type AuthPolicy } from './lib/authPolicy.js';
import type { KeyScope, PublicApiKey } from './lib/tokenStore.js';
import { paint } from './initCommand.js';

/**
 * `asr keys`: manage access keys from the terminal. Works on the data dir
 * directly, so it needs no running router, and a running one picks changes up
 * on its next request (keys are read from disk each time).
 *
 * Same rules as the web UI: the main key can be rotated but never revoked, and
 * the last admin key is never revoked.
 */

export class KeysError extends Error {}

export type KeysCommand =
  | { kind: 'list' }
  | { kind: 'create'; name: string; scope: KeyScope }
  | { kind: 'rotate'; ref: string }
  | { kind: 'revoke'; ref: string };

export function keysUsage(): string {
  return [
    'Usage: asr keys [command] [options]',
    '',
    'Commands:',
    '  list                          show every key (the default)',
    '  create <name> [--webhook]     new key; admin unless --webhook',
    '  rotate <id|name>              new value for a key; the old one stops working',
    '  revoke <id|name>              delete a key (never the main key)',
    '',
    'Options:',
    '  --data-dir <path>   default ~/.agent-session-router',
    '  -h, --help          show this help',
    '',
    'Webhook keys can only post events to a session: give those to CI.',
  ].join('\n');
}

/** Parses everything after `asr keys`, minus --data-dir (handled by the caller). */
export function parseKeysArgs(argv: string[]): KeysCommand {
  const [sub = 'list', ...rest] = argv;
  const positional = rest.filter((a) => !a.startsWith('-'));
  const flags = rest.filter((a) => a.startsWith('-'));
  const unknown = flags.filter((f) => f !== '--webhook' && f !== '--admin');

  if (sub === 'list' || sub === 'ls') {
    if (rest.length) throw new KeysError(`unexpected argument: ${rest[0]}`);
    return { kind: 'list' };
  }
  if (unknown.length) throw new KeysError(`unknown option: ${unknown[0]}`);
  if (sub === 'create' || sub === 'new') {
    const name = positional.join(' ').trim();
    if (!name) throw new KeysError('create needs a name, e.g. asr keys create github-actions --webhook');
    return { kind: 'create', name, scope: flags.includes('--webhook') ? 'webhook' : 'admin' };
  }
  if (sub === 'rotate' || sub === 'revoke' || sub === 'rm') {
    if (positional.length !== 1) throw new KeysError(`${sub} needs exactly one key id or name`);
    if (flags.length) throw new KeysError(`unknown option: ${flags[0]}`);
    return { kind: sub === 'rotate' ? 'rotate' : 'revoke', ref: positional[0] };
  }
  throw new KeysError(`unknown keys command: ${sub}`);
}

/** A key by id, or by name (case-insensitive). Ambiguous names are refused. */
function findKey(policy: AuthPolicy, ref: string): PublicApiKey {
  const keys = policy.listKeys();
  const byId = keys.find((k) => k.id === ref);
  if (byId) return byId;
  const byName = keys.filter((k) => k.name.toLowerCase() === ref.toLowerCase());
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new KeysError(`more than one key is named "${ref}"; use its id`);
  throw new KeysError(`no key with id or name "${ref}". Run \`asr keys\` to list them.`);
}

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export interface KeysOutcome {
  text: string;
  /** Exit code: 0 on success. */
  code: number;
}

/** Runs a keys command against a data dir and returns what to print. */
export function runKeys(command: KeysCommand, dataDir: string, stream: NodeJS.WriteStream = process.stdout): KeysOutcome {
  const p = paint(stream);
  const policy = resolveAuthPolicy(undefined, dataDir);
  const note = process.env.ROUTER_AUTH_TOKEN
    ? `\n   ${p.warn('Note:')} ROUTER_AUTH_TOKEN is set, so a router started with it ignores these keys.\n`
    : '';

  const reveal = (title: string, token: string) => {
    const inner = token.length + 4;
    return [
      '',
      `   ${p.ok('✓')} ${title}`,
      '',
      `   ${p.dim('┌' + '─'.repeat(inner) + '┐')}`,
      `   ${p.dim('│')}  ${p.bold(token)}  ${p.dim('│')}`,
      `   ${p.dim('└' + '─'.repeat(inner) + '┘')}`,
      `   ${p.warn('Copy it now.')} ${p.dim('It is shown only this once.')}`,
      '',
    ].join('\n');
  };

  switch (command.kind) {
    case 'list': {
      const keys = policy.listKeys();
      if (keys.length === 0) {
        return { text: `\n   No keys yet. Run ${p.brand('asr init')} to create your first.\n${note}\n`, code: 0 };
      }
      const nameWidth = Math.max(4, ...keys.map((k) => k.name.length));
      const head = `   ${'NAME'.padEnd(nameWidth)}  ${'ID'.padEnd(8)}  ${'SCOPE'.padEnd(7)}  ${'CREATED'.padEnd(9)}  LAST USED`;
      const rows = keys.map(
        (k) =>
          `   ${k.name.padEnd(nameWidth)}  ${p.dim(k.id.padEnd(8))}  ${k.scope.padEnd(7)}  ${ago(k.createdAt).padEnd(9)}  ${ago(k.lastUsedAt).padEnd(9)}${k.primary ? `  ${p.brand('main')}` : ''}`,
      );
      return { text: ['', p.dim(head), ...rows, '', note].join('\n'), code: 0 };
    }
    case 'create': {
      const { token, key } = policy.createKey(command.name, command.scope);
      return { text: reveal(`Created ${key.scope} key "${key.name}" ${p.dim(`(${key.id})`)}`, token) + note, code: 0 };
    }
    case 'rotate': {
      const key = findKey(policy, command.ref);
      const rotated = policy.rotateKey(key.id)!;
      return {
        text:
          reveal(`Rotated "${key.name}" ${p.dim(`(${key.id})`)}. The old value no longer works.`, rotated.token) +
          `   ${p.dim('A browser signed in with the old value will need to sign in again.')}\n${note}\n`,
        code: 0,
      };
    }
    case 'revoke': {
      const key = findKey(policy, command.ref);
      if (key.primary) {
        throw new KeysError(`"${key.name}" is the main key. It can't be revoked; rotate it instead: asr keys rotate ${key.id}`);
      }
      if (policy.isLastAdminKey(key.id)) {
        throw new KeysError(`"${key.name}" is the last admin key. Create another admin key first.`);
      }
      policy.revokeKey(key.id);
      return { text: `\n   ${p.ok('✓')} Revoked "${key.name}" ${p.dim(`(${key.id})`)}. Anything using it stops working now.\n${note}\n`, code: 0 };
    }
  }
}

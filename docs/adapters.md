# Writing a SessionAdapter

The router core (`SessionRegistry`, `routes/sessions.ts`, `routes/webhooks.ts`)
only ever calls the `SessionAdapter` interface (`src/adapters/SessionAdapter.ts`):

```ts
interface SessionAdapter {
  readonly agentType: 'claude' | 'codex';
  create(input: CreateSessionInput, sessionId: string): Promise<AdapterHandle>;
  deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void>;
  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void;
  destroy(handle: AdapterHandle): Promise<void>;
}
```

- `create` provisions whatever the agent needs (spawn a process, allocate a
  port, write config) and returns a handle. `handle.info` is the subset that
  gets persisted onto the `SessionRecord` (keep it JSON-serializable).
- `deliver` pushes one event in. It should resolve once the event has been
  *sent*, not once the agent has finished processing it — same "no ack"
  semantics as Claude Code Channels.
- `onReply` is called once per session, right after `create()` resolves
  (see `SessionRegistry.create`). Store the callback and invoke it whenever
  the agent produces output worth routing back out.
- `destroy` tears everything down: kill processes, close listeners, free
  resources.

See `src/adapters/claude/ClaudeAdapter.ts` for the reference implementation
(spawns `claude` CLI + a channel subprocess, talks to it over local HTTP).

## Adding the Codex CLI adapter (v1.1)

`src/adapters/codex/CodexAdapter.ts` currently stubs every method with
`NotImplementedError`. The real implementation should bridge to
`codex app-server` — a JSON-RPC 2.0 server over stdio or `--listen ws://`:

- `create()`: spawn `codex app-server`, call `thread/start`, store the
  returned `threadId` in the handle.
- `deliver()`: call `turn/steer` if a turn is in-flight (closest analog to
  Channels' live push), otherwise `thread/inject_items` to append to the
  thread's history.
- `onReply()`: subscribe to `turn/completed` / `item/completed`
  notifications on the JSON-RPC connection and forward them through the
  callback.
- `destroy()`: `thread` cleanup + kill the `app-server` process.

A weaker but simpler fallback for `deliver()` exists if the JSON-RPC
integration proves too heavy for a first pass: `codex exec resume <threadId>
"<prompt>"` — spawns a new process per delivery rather than pushing into a
live one, but requires no persistent JSON-RPC connection.

Prior art: `raysonmeng/agent-bridge` (npm `@raysonmeng/agentbridge`) already
bridges Claude Code Channels to the Codex app-server and is worth reading
before starting this.

# agentsh Integration for Freshell

**Date:** 2026-03-27
**Status:** Draft

## Summary

Integrate [agentsh](https://www.agentsh.org) into Freshell to sandbox coding CLI agents (Claude Code, Codex, etc.) with policy-based command and network controls. agentsh wraps each agent spawn via `agentsh exec`, enforcing security policies without requiring a persistent server or shell shim. The feature is Linux-only, toggled via Settings, and degrades gracefully on unsupported platforms.

## Scope

- **In scope:** Coding CLI terminals only (Claude Code, Codex, OpenCode, and extension-registered CLIs)
- **Out of scope:** Plain shell terminals (user controls those directly)
- **Integration mode:** `agentsh exec` wrapping per spawn (no shell shim, no agentsh server)

## Design

### 1. OS Detection & Capability Discovery

A new module `server/agentsh/detect.ts` runs `agentsh detect --json` at server startup via `child_process.execFile`.

**Result type:**

```typescript
interface AgentshStatus {
  available: boolean
  platform: string | null
  protectionScore: number | null
  capabilities: Record<string, boolean> | null
  version: string | null
  error?: string
}
```

**Detection logic:**
1. Check if `agentsh` binary exists on PATH (via `which agentsh`)
2. If found, run `agentsh --version` to get version string and confirm it's functional
3. Run `agentsh detect` and parse the text output (capabilities table format, as documented). If `agentsh detect` supports `--json` output, prefer that; otherwise parse the text table. Verify the actual output format during implementation.
4. If not found or platform is not Linux, set `available: false` with descriptive `error`
5. Result cached in a singleton; re-detection available via API

### 2. Settings & Configuration

**New field in `ServerSettings` (shared/settings.ts):**

```typescript
agentsh: {
  enabled: boolean       // default: false
  policyPath?: string    // optional custom policy file path
}
```

**Default values:**
- `enabled: false` (opt-in)
- `policyPath: undefined` (uses built-in default)

**Built-in default policy:** `server/agentsh/default-policy.yaml` ships with Freshell. Provides sensible defaults for coding agents:
- Allow: dev tools (git, node, npm, python3, pip), package registries, localhost
- Block: privilege escalation (sudo, su), network tools (ssh, nc), destructive commands (rm -rf), cloud metadata endpoints, private network ranges

Users override by setting `policyPath` to their own YAML file.

**Validation:** The `enabled` toggle is only effective when `AgentshStatus.available` is `true`. The server ignores `enabled: true` when agentsh is unavailable (no error, just no wrapping).

### 3. Spawn Wrapping

**Location:** `terminal-registry.ts`, in `TerminalRegistry.create()` — between the existing `buildSpawnSpec()` call and `pty.spawn()`. The wrapping logic lives in `server/agentsh/wrap.ts` and is called synchronously. Both `buildSpawnSpec()` and `create()` remain synchronous — no async migration needed.

**Trigger:** When all of these are true:
- Mode is a coding CLI (not `'shell'`)
- `settings.agentsh.enabled` is `true`
- `AgentshStatus.available` is `true`

**Process:**

1. `buildSpawnSpec()` resolves the coding CLI command normally (unchanged)
2. `TerminalRegistry.create()` calls `wrapWithAgentsh(spawnSpec, cwd, settings)` (synchronous)
3. Inside `wrapWithAgentsh()`:
   a. Create agentsh session via `child_process.execFileSync` (synchronous — this is a short-lived local command, typically <100ms):
      ```
      agentsh session create --workspace <cwd>
      ```
      If `policyPath` is configured, add `--policy <policyPath>` to session create:
      ```
      agentsh session create --workspace <cwd> --policy <policyPath>
      ```
   b. Parse session ID from output (verify whether output is JSON by default or requires `--json` flag during implementation)
   c. Transform the spawn spec:
      - **Before:** `{ file: "claude", args: ["--resume", "abc", ...] }`
      - **After:** `{ file: "agentsh", args: ["exec", "--root", cwd, sessionId, "--", "claude", "--resume", "abc", ...] }`
4. Return transformed spec (or original spec on failure)
5. `pty.spawn()` uses the (possibly wrapped) spec
6. Store session ID in `TerminalRecord.agentshSessionId` (new field on `TerminalRecord`; stored for potential future use in audit/debugging but not read by current code)

**Why synchronous:** `TerminalRegistry.create()` is synchronous today, and making it async would cascade changes through `ws-handler.ts` and dozens of test call sites. `agentsh session create` is a short-lived local command that completes in <100ms, so `execFileSync` with a 5-second timeout is appropriate.

**Note on `--pty` flag:** Since node-pty already allocates a PTY, the `--pty` flag is omitted from `agentsh exec` args to avoid double-PTY allocation. Verify during implementation that agentsh handles inherited PTY correctly without the flag.

**CLI contract verification:** The `agentsh exec` command-line format above is based on current agentsh docs. During implementation, verify the actual CLI contract matches by running `agentsh exec --help` on a test system.

**Error handling:**
- `agentsh session create` failure: log warning, return original unwrapped spec (graceful degradation)
- `agentsh exec` runtime failure: terminal displays agentsh error output directly to the user

**Environment variables:** Existing `FRESHELL_*` vars pass through. agentsh adds `AGENTSH_SESSION_ID` and `AGENTSH_IN_SESSION=1`.

### 4. API

**New endpoints:**

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/agentsh/status` | Returns cached `AgentshStatus` |
| `POST` | `/api/agentsh/detect` | Re-runs detection, updates cache |

**Settings:** Uses existing `PATCH /api/settings` with the new `agentsh` field. No new settings route needed.

**WebSocket:** Settings changes broadcast via existing `settings.updated` message. No new WS message types.

The `terminal.create` flow is unchanged from the client's perspective. Wrapping is server-side and transparent.

### 5. Settings UI

A new section in the Settings panel (under Safety or a new "Sandboxing" heading):

**Components:**
- **Toggle:** "Enable agentsh sandboxing for coding agents"
  - Disabled (grayed out) when `AgentshStatus.available` is `false`
  - Tooltip explains why when disabled (e.g., "agentsh not installed" or "Requires Linux")
- **Status badge:** Shows availability and protection info
  - Available: "agentsh v0.9.8 - Protection: 100%"
  - Unavailable: "agentsh not found" or "Not supported on macOS"
- **Policy path input:** Text field for custom policy file path
  - Collapsed by default, shown only when toggle is enabled
  - Placeholder: "Uses built-in default policy"

**Data flow:**
1. Client fetches `GET /api/agentsh/status` on settings panel open
2. Toggle state from `settings.agentsh.enabled`
3. Toggle change sends `PATCH /api/settings { agentsh: { enabled: true } }`
4. Broadcast updates all connected clients

### 6. File Structure

New files:
```
server/agentsh/
  detect.ts           # Detection logic (agentsh detect --json)
  wrap.ts             # Spawn spec transformation
  default-policy.yaml # Built-in security policy
  index.ts            # Module exports
src/components/settings/
  AgentshSettings.tsx  # Settings UI section
```

Modified files:
```
shared/settings.ts           # Add agentsh to ServerSettings type, schema builders,
                             # defaults, patch schema, sanitize, and compose functions
server/terminal-registry.ts  # Call wrapWithAgentsh() in create(), add agentshSessionId
                             # field to TerminalRecord
server/index.ts              # Mount /api/agentsh routes, run detection at startup
```

## Testing

### Unit Tests

- **`test/unit/server/agentsh/detect.test.ts`**
  - Binary not found on PATH → `available: false`
  - Linux with full capabilities → correct parsing
  - macOS/Windows → `available: false` with platform error
  - JSON parse failure → `available: false` with error message
  - Timeout handling

- **`test/unit/server/agentsh/wrap.test.ts`**
  - Coding CLI spawn spec → correctly wrapped with agentsh exec
  - Custom policy path → `--policy` flag inserted
  - Session create failure → returns original spec unchanged (graceful fallback)
  - Shell mode → not wrapped (passthrough)
  - agentsh disabled in settings → not wrapped
  - agentsh unavailable → not wrapped

### Integration Tests

- **`test/server/agentsh-settings.test.ts`**
  - PATCH /api/settings with agentsh config → persisted and broadcast
  - GET /api/agentsh/status → returns correct structure
  - POST /api/agentsh/detect → re-runs detection

- **`test/server/ws-terminal-create-agentsh.test.ts`**
  - terminal.create with agentsh enabled → spawn args include agentsh exec wrapper
  - terminal.create with agentsh disabled → normal spawn (no wrapping)

### E2E Tests (conditional on agentsh availability)

- Spawn coding CLI under agentsh → verify `AGENTSH_IN_SESSION=1` in terminal output

## Non-Goals

- No agentsh server mode (no persistent daemon)
- No shell shim installation (no system-wide `/bin/bash` replacement)
- No per-tab agentsh toggle (global setting only)
- No policy editing UI (file path only; edit the YAML externally)
- No audit log viewer in Freshell UI

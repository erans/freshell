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
2. If found, run `agentsh detect --json` and parse output
3. If not found or platform is not Linux, set `available: false` with descriptive `error`
4. Result cached in a singleton; re-detection available via API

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

**Location:** `terminal-registry.ts`, in `buildSpawnSpec()`

**Trigger:** When all of these are true:
- Mode is a coding CLI (not `'shell'`)
- `settings.agentsh.enabled` is `true`
- `AgentshStatus.available` is `true`

**Process:**

1. Resolve the coding CLI command normally (existing `resolveCodingCliCommand()`)
2. Create an agentsh session:
   ```
   agentsh session create --workspace <cwd> --json
   ```
3. Parse session ID from JSON output
4. Transform the spawn spec:
   - **Before:** `{ file: "claude", args: ["--resume", "abc", ...] }`
   - **After:** `{ file: "agentsh", args: ["exec", "--pty", "--root", cwd, sessionId, "--", "claude", "--resume", "abc", ...] }`
5. If `policyPath` is configured, insert `["--policy", policyPath]` before the session ID
6. Store session ID in `TerminalRecord` metadata

**Error handling:**
- `agentsh session create` failure: log warning, spawn without wrapping (graceful degradation)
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
shared/settings.ts           # Add agentsh settings schema
server/terminal-registry.ts  # Call wrap logic in buildSpawnSpec()
server/index.ts              # Mount /api/agentsh routes, run detection at startup
server/settings-router.ts    # No changes (generic PATCH handles it)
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

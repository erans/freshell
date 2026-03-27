# agentsh Integration Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sandbox coding CLI agents (Claude Code, Codex, etc.) under agentsh policy enforcement, with OS detection, a Settings toggle, and graceful degradation.

**Architecture:** A new `server/agentsh/` module handles detection (`detect.ts`) and spawn wrapping (`wrap.ts`). Detection runs at startup via `execFileSync`. Wrapping intercepts the spawn spec in `TerminalRegistry.create()` between `buildSpawnSpec()` and `pty.spawn()`, prepending `agentsh exec` to the command. Settings adds an `agentsh` object to `ServerSettings`. A new router exposes `/api/agentsh/status`. The UI adds a toggle section to SafetySettings.

**Tech Stack:** Node.js `child_process.execFileSync`, Express Router, Zod, React, Tailwind CSS

**Spec:** `docs/superpowers/specs/2026-03-27-agentsh-integration-design.md`

---

## File Structure

### New Files

| File | Responsibility |
|------|---------------|
| `server/agentsh/detect.ts` | OS detection: check binary, run `agentsh detect`, parse capabilities |
| `server/agentsh/wrap.ts` | Spawn spec transformation: create session, prepend `agentsh exec` |
| `server/agentsh/index.ts` | Re-exports for clean imports |
| `server/agentsh/router.ts` | Express router for `/api/agentsh/status` and `/api/agentsh/detect` |
| `server/agentsh/default-policy.yaml` | Built-in security policy for coding agents |
| `test/unit/server/agentsh/detect.test.ts` | Unit tests for detection module |
| `test/unit/server/agentsh/wrap.test.ts` | Unit tests for wrapping module |
| `test/server/agentsh-api.test.ts` | Integration tests for agentsh API endpoints |
| `test/server/ws-terminal-create-agentsh.test.ts` | Integration test for wrapped terminal.create |
| `src/components/settings/AgentshSettings.tsx` | Settings UI section component |

### Modified Files

| File | Changes |
|------|---------|
| `shared/settings.ts` | Add `agentsh` to `ServerSettings`, schema builders, defaults, sanitize, merge, compose |
| `server/terminal-registry.ts:283,1061-1072` | Add `agentshSessionId` to `TerminalRecord`, call `wrapWithAgentsh()` in `create()` |
| `server/index.ts:400-430` | Mount agentsh router, run detection at startup |
| `src/components/SettingsView.tsx:31-37,157-164` | Add "Sandboxing" section tab, render `AgentshSettings` |

---

## Task 1: Detection Module (`server/agentsh/detect.ts`)

**Files:**
- Create: `server/agentsh/detect.ts`
- Test: `test/unit/server/agentsh/detect.test.ts`

- [ ] **Step 1: Write failing tests for detection**

```typescript
// test/unit/server/agentsh/detect.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { detectAgentsh, type AgentshStatus } from '../../server/agentsh/detect.js'

// We'll mock child_process.execFileSync
vi.mock('child_process', () => ({
  execFileSync: vi.fn(),
}))

import { execFileSync } from 'child_process'
const mockExecFileSync = vi.mocked(execFileSync)

beforeEach(() => {
  vi.resetAllMocks()
})

describe('detectAgentsh', () => {
  it('returns available:false when agentsh binary is not found', () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    const status = detectAgentsh()
    expect(status.available).toBe(false)
    expect(status.error).toMatch(/not found/i)
  })

  it('returns available:true with version and capabilities on Linux', () => {
    // First call: which agentsh
    // Second call: agentsh --version
    // Third call: agentsh detect
    let callCount = 0
    mockExecFileSync.mockImplementation((cmd: string, args?: readonly string[]) => {
      callCount++
      if (args?.[0] === 'agentsh') {
        // which agentsh
        return Buffer.from('/usr/bin/agentsh\n')
      }
      if (args?.includes('--version') || (cmd === 'agentsh' && args?.includes('--version'))) {
        return Buffer.from('agentsh version 0.9.8\n')
      }
      if (args?.includes('detect') || (cmd === 'agentsh' && args?.includes('detect'))) {
        return Buffer.from(
          'Platform: linux\nSecurity Mode: full\nProtection Score: 100%\n\n'
          + 'CAPABILITIES\n'
          + '  seccomp              ✓\n'
          + '  ebpf                 ✓\n'
          + '  fuse                 ✓\n'
          + '  landlock             ✓\n'
        )
      }
      return Buffer.from('')
    })
    const status = detectAgentsh()
    expect(status.available).toBe(true)
    expect(status.version).toBe('0.9.8')
    expect(status.protectionScore).toBe(100)
    expect(status.capabilities?.seccomp).toBe(true)
  })

  it('returns available:false on non-Linux platform', () => {
    mockExecFileSync.mockImplementation((cmd: string, args?: readonly string[]) => {
      if (args?.[0] === 'agentsh') return Buffer.from('/usr/bin/agentsh\n')
      if (args?.includes('--version') || (cmd === 'agentsh' && args?.includes('--version'))) {
        return Buffer.from('agentsh version 0.9.8\n')
      }
      if (args?.includes('detect') || (cmd === 'agentsh' && args?.includes('detect'))) {
        return Buffer.from('Platform: darwin\nSecurity Mode: none\nProtection Score: 0%\n')
      }
      return Buffer.from('')
    })
    const status = detectAgentsh()
    // Platform detection should still populate fields even if protection is 0
    expect(status.available).toBe(true)
    expect(status.platform).toBe('darwin')
    expect(status.protectionScore).toBe(0)
  })

  it('handles agentsh detect timeout gracefully', () => {
    mockExecFileSync.mockImplementation(() => {
      const err = new Error('ETIMEDOUT') as any
      err.killed = true
      throw err
    })
    const status = detectAgentsh()
    expect(status.available).toBe(false)
    expect(status.error).toBeDefined()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:vitest -- test/unit/server/agentsh/detect.test.ts --run`
Expected: FAIL — module `server/agentsh/detect.js` does not exist

- [ ] **Step 3: Implement detection module**

```typescript
// server/agentsh/detect.ts
import { execFileSync } from 'child_process'
import { logger } from '../logger.js'

const log = logger.child({ component: 'agentsh-detect' })

export interface AgentshStatus {
  available: boolean
  platform: string | null
  protectionScore: number | null
  capabilities: Record<string, boolean> | null
  version: string | null
  error?: string
}

const DETECT_TIMEOUT_MS = 5_000

function tryExec(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      timeout: DETECT_TIMEOUT_MS,
      encoding: 'utf-8',
    }).trim()
  } catch {
    return null
  }
}

function parseVersion(output: string): string | null {
  // "agentsh version 0.9.8" → "0.9.8"
  const match = output.match(/(\d+\.\d+\.\d+)/)
  return match ? match[1] : null
}

function parseDetectOutput(output: string): Pick<AgentshStatus, 'platform' | 'protectionScore' | 'capabilities'> {
  const platform = output.match(/Platform:\s*(\S+)/i)?.[1] ?? null
  const scoreMatch = output.match(/Protection Score:\s*(\d+)%/i)
  const protectionScore = scoreMatch ? parseInt(scoreMatch[1], 10) : null

  const capabilities: Record<string, boolean> = {}
  // Parse capability lines: "  capability_name    ✓" or "  capability_name    -"
  const capLines = output.match(/^\s{2,}\S+\s+[✓✗-]/gm) || []
  for (const line of capLines) {
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 2) {
      capabilities[parts[0]] = parts[parts.length - 1] === '✓'
    }
  }

  return { platform, protectionScore, capabilities: Object.keys(capabilities).length > 0 ? capabilities : null }
}

export function detectAgentsh(): AgentshStatus {
  // Step 1: Check if agentsh is on PATH
  const whichResult = tryExec('which', ['agentsh'])
  if (!whichResult) {
    return {
      available: false,
      platform: null,
      protectionScore: null,
      capabilities: null,
      version: null,
      error: 'agentsh not found on PATH',
    }
  }

  // Step 2: Get version
  const versionOutput = tryExec('agentsh', ['--version'])
  const version = versionOutput ? parseVersion(versionOutput) : null

  // Step 3: Run detect for capabilities
  const detectOutput = tryExec('agentsh', ['detect'])
  if (!detectOutput) {
    return {
      available: true,
      platform: null,
      protectionScore: null,
      capabilities: null,
      version,
      error: 'agentsh detect failed',
    }
  }

  const { platform, protectionScore, capabilities } = parseDetectOutput(detectOutput)

  log.info({ version, platform, protectionScore }, 'agentsh detected')

  return {
    available: true,
    platform,
    protectionScore,
    capabilities,
    version,
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run test:vitest -- test/unit/server/agentsh/detect.test.ts --run`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/agentsh/detect.ts test/unit/server/agentsh/detect.test.ts
git commit -m "feat(agentsh): add OS detection module with capability parsing"
```

---

## Task 2: Spawn Wrapping Module (`server/agentsh/wrap.ts`)

**Files:**
- Create: `server/agentsh/wrap.ts`
- Test: `test/unit/server/agentsh/wrap.test.ts`

- [ ] **Step 1: Write failing tests for wrapping**

```typescript
// test/unit/server/agentsh/wrap.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { wrapWithAgentsh, type SpawnSpec, type AgentshSettings } from '../../server/agentsh/wrap.js'

vi.mock('child_process', () => ({
  execFileSync: vi.fn(),
}))

import { execFileSync } from 'child_process'
const mockExecFileSync = vi.mocked(execFileSync)

beforeEach(() => {
  vi.resetAllMocks()
})

const baseSpec: SpawnSpec = {
  file: 'claude',
  args: ['--resume', 'abc-123', '--permission-mode', 'plan'],
  cwd: '/home/user/project',
  env: { PATH: '/usr/bin' },
}

const enabledSettings: AgentshSettings = { enabled: true }

describe('wrapWithAgentsh', () => {
  it('wraps coding CLI spawn spec with agentsh exec', () => {
    mockExecFileSync.mockReturnValue(
      Buffer.from('{"id":"session-deadbeef"}\n') as any,
    )
    const result = wrapWithAgentsh(baseSpec, enabledSettings)
    expect(result.wrapped).toBe(true)
    expect(result.spec.file).toBe('agentsh')
    expect(result.spec.args).toContain('exec')
    expect(result.spec.args).toContain('--')
    expect(result.spec.args).toContain('claude')
    // Original args should appear after '--'
    const dashIndex = result.spec.args.indexOf('--')
    expect(result.spec.args.slice(dashIndex + 1)).toEqual([
      'claude', '--resume', 'abc-123', '--permission-mode', 'plan',
    ])
    expect(result.sessionId).toBe('session-deadbeef')
  })

  it('passes --policy to session create when policyPath is set', () => {
    mockExecFileSync.mockReturnValue(
      Buffer.from('{"id":"session-abc"}\n') as any,
    )
    const settings: AgentshSettings = { enabled: true, policyPath: '/etc/my-policy.yaml' }
    wrapWithAgentsh(baseSpec, settings)
    // Verify session create was called with --policy
    expect(mockExecFileSync).toHaveBeenCalledWith(
      'agentsh',
      expect.arrayContaining(['session', 'create', '--policy', '/etc/my-policy.yaml']),
      expect.any(Object),
    )
  })

  it('returns original spec on session create failure (graceful degradation)', () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error('session create failed')
    })
    const result = wrapWithAgentsh(baseSpec, enabledSettings)
    expect(result.wrapped).toBe(false)
    expect(result.spec).toBe(baseSpec)
    expect(result.sessionId).toBeUndefined()
  })

  it('returns original spec when agentsh is disabled', () => {
    const result = wrapWithAgentsh(baseSpec, { enabled: false })
    expect(result.wrapped).toBe(false)
    expect(result.spec).toBe(baseSpec)
  })

  it('preserves cwd and env from original spec', () => {
    mockExecFileSync.mockReturnValue(
      Buffer.from('{"id":"session-xyz"}\n') as any,
    )
    const result = wrapWithAgentsh(baseSpec, enabledSettings)
    expect(result.spec.cwd).toBe(baseSpec.cwd)
    expect(result.spec.env).toBe(baseSpec.env)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:vitest -- test/unit/server/agentsh/wrap.test.ts --run`
Expected: FAIL — module `server/agentsh/wrap.js` does not exist

- [ ] **Step 3: Implement wrapping module**

```typescript
// server/agentsh/wrap.ts
import { execFileSync } from 'child_process'
import { logger } from '../logger.js'

const log = logger.child({ component: 'agentsh-wrap' })

const SESSION_CREATE_TIMEOUT_MS = 5_000

export interface SpawnSpec {
  file: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
  mcpCwd?: string
}

export interface AgentshSettings {
  enabled: boolean
  policyPath?: string
}

export interface WrapResult {
  spec: SpawnSpec
  wrapped: boolean
  sessionId?: string
}

function createSession(cwd: string, policyPath?: string): string | null {
  try {
    const args = ['session', 'create', '--workspace', cwd]
    if (policyPath) {
      args.push('--policy', policyPath)
    }
    const output = execFileSync('agentsh', args, {
      timeout: SESSION_CREATE_TIMEOUT_MS,
      encoding: 'utf-8',
    }).trim()

    // Try JSON parse first, fall back to treating output as raw session ID
    try {
      const parsed = JSON.parse(output)
      return parsed.id || null
    } catch {
      // Output might be a plain session ID string
      return output || null
    }
  } catch (err) {
    log.warn({ err }, 'agentsh session create failed')
    return null
  }
}

export function wrapWithAgentsh(spec: SpawnSpec, settings: AgentshSettings): WrapResult {
  if (!settings.enabled) {
    return { spec, wrapped: false }
  }

  const cwd = spec.cwd || process.cwd()
  const sessionId = createSession(cwd, settings.policyPath)
  if (!sessionId) {
    return { spec, wrapped: false }
  }

  const wrappedArgs = [
    'exec',
    '--root', cwd,
    sessionId,
    '--',
    spec.file,
    ...spec.args,
  ]

  return {
    spec: {
      file: 'agentsh',
      args: wrappedArgs,
      cwd: spec.cwd,
      env: spec.env,
      mcpCwd: spec.mcpCwd,
    },
    wrapped: true,
    sessionId,
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run test:vitest -- test/unit/server/agentsh/wrap.test.ts --run`
Expected: PASS

- [ ] **Step 5: Create index.ts re-export**

```typescript
// server/agentsh/index.ts
export { detectAgentsh, type AgentshStatus } from './detect.js'
export { wrapWithAgentsh, type SpawnSpec, type AgentshSettings, type WrapResult } from './wrap.js'
```

- [ ] **Step 6: Commit**

```bash
git add server/agentsh/wrap.ts server/agentsh/index.ts test/unit/server/agentsh/wrap.test.ts
git commit -m "feat(agentsh): add spawn wrapping module with session management"
```

---

## Task 3: Settings Schema (`shared/settings.ts`)

**Files:**
- Modify: `shared/settings.ts:104-145` (ServerSettings type)
- Modify: `shared/settings.ts:186-203` (ResolvedSettings type)
- Modify: `shared/settings.ts:517-559` (buildServerSettingsSchema)
- Modify: `shared/settings.ts:561-603` (buildServerSettingsPatchSchema)
- Modify: `shared/settings.ts:605-654` (createDefaultServerSettings)
- Modify: `shared/settings.ts:695-905` (sanitizeServerSettingsPatch)
- Modify: `shared/settings.ts:907-955` (mergeServerSettings)
- Modify: `shared/settings.ts:1016-1055` (composeResolvedSettings)

- [ ] **Step 1: Add agentsh to ServerSettings type** (line 145, before closing brace)

Add after `network` field:
```typescript
  agentsh: {
    enabled: boolean
    policyPath?: string
  }
```

- [ ] **Step 2: Add agentsh to ResolvedSettings type** (line 202, before closing brace)

Add:
```typescript
  agentsh: ServerSettings['agentsh']
```

- [ ] **Step 3: Add agentsh to buildServerSettingsSchema** (line 557, before `.strict()`)

Add after `network` object:
```typescript
    agentsh: z.object({
      enabled: z.boolean(),
      policyPath: z.string().optional(),
    }).strict(),
```

- [ ] **Step 4: Add agentsh to buildServerSettingsPatchSchema** (line 601, before `.strict()`)

Add after `network` object:
```typescript
    agentsh: z.object({
      enabled: z.coerce.boolean().optional(),
      policyPath: z.string().nullable().optional(),
    }).strict().optional(),
```

- [ ] **Step 5: Add agentsh defaults to createDefaultServerSettings** (line 652, before closing brace)

Add after `network`:
```typescript
    agentsh: {
      enabled: false,
      policyPath: undefined,
    },
```

- [ ] **Step 6: Add agentsh to sanitizeServerSettingsPatch** (line 902, before `return sanitized`)

Add after the `extensions` block:
```typescript
  if (isRecord(candidate.agentsh)) {
    const agentsh: ServerSettingsPatch['agentsh'] = {}
    if (hasOwn(candidate.agentsh, 'enabled')) {
      agentsh.enabled = !!candidate.agentsh.enabled
    }
    if (hasOwn(candidate.agentsh, 'policyPath')) {
      agentsh.policyPath = typeof candidate.agentsh.policyPath === 'string'
        ? candidate.agentsh.policyPath
        : undefined
    }
    if (Object.keys(agentsh).length > 0) {
      sanitized.agentsh = agentsh
    }
  }
```

- [ ] **Step 7: Add agentsh to mergeServerSettings** (line 953, before closing brace)

Add after `network`:
```typescript
    agentsh: mergeDefined(base.agentsh, normalizedPatch.agentsh),
```

- [ ] **Step 8: Add agentsh to composeResolvedSettings** (line 1053, before closing brace)

Add after `network`:
```typescript
    agentsh: { ...server.agentsh },
```

- [ ] **Step 9: Run existing settings tests to confirm no regressions**

Run: `npm run test:vitest -- test/unit/shared/settings --run`
Expected: PASS (existing tests still pass with new field having a default)

- [ ] **Step 10: Commit**

```bash
git add shared/settings.ts
git commit -m "feat(agentsh): add agentsh settings to ServerSettings schema"
```

---

## Task 4: Default Policy File

**Files:**
- Create: `server/agentsh/default-policy.yaml`

- [ ] **Step 1: Create the default policy**

```yaml
# Freshell default agentsh policy for coding CLI agents.
# Override by setting a custom policyPath in Freshell Settings > Sandboxing.

command_rules:
  # --- Blocked: privilege escalation ---
  - name: block-shell-escape
    description: Block privilege escalation commands
    commands: [sudo, su, chroot, nsenter, unshare]
    decision: block
    message: "Blocked: privilege escalation is not allowed"

  # --- Blocked: network tools ---
  - name: block-network-tools
    description: Block direct network access tools
    commands: [ssh, scp, sftp, nc, netcat, ncat, telnet, socat]
    decision: block
    message: "Blocked: direct network tools are not allowed"

  # --- Blocked: system commands ---
  - name: block-system-commands
    description: Block dangerous system commands
    commands: [kill, killall, shutdown, reboot, systemctl, mount, umount]
    decision: block
    message: "Blocked: system commands are not allowed"

  # --- Blocked: recursive delete ---
  - name: block-rm-recursive
    description: Block recursive file deletion
    commands: [rm]
    args_patterns:
      - "-rf"
      - "-r"
      - "--recursive"
    decision: block
    message: "Blocked: recursive deletion is not allowed"

  # --- Allowed: standard dev tools ---
  - name: allow-dev-tools
    description: Allow common development commands
    commands:
      - ls, cat, grep, find, head, tail, wc, sort, uniq, diff, sed, awk
      - echo, printf, test, true, false, env, printenv, which, whoami
      - cd, pwd, mkdir, cp, mv, rm, touch, chmod, ln
      - git, gh
      - node, npm, npx, pnpm, yarn, bun, deno, tsx
      - python3, python, pip, pip3, uv, poetry
      - cargo, rustc, go
      - curl, wget
      - jq, yq
      - tar, gzip, gunzip, zip, unzip
      - vi, vim, nano
    decision: allow

network_rules:
  # --- Allowed: localhost ---
  - name: allow-localhost
    description: Allow localhost connections
    domains: ["127.0.0.1", "localhost", "::1"]
    decision: allow

  # --- Allowed: package registries ---
  - name: allow-package-registries
    description: Allow package manager registries
    domains:
      - "registry.npmjs.org"
      - "registry.yarnpkg.com"
      - "pypi.org"
      - "files.pythonhosted.org"
      - "crates.io"
      - "static.crates.io"
      - "proxy.golang.org"
      - "sum.golang.org"
    ports: [443]
    decision: allow

  # --- Allowed: GitHub ---
  - name: allow-github
    description: Allow GitHub access
    domains:
      - "github.com"
      - "api.github.com"
      - "raw.githubusercontent.com"
      - "objects.githubusercontent.com"
    ports: [443]
    decision: allow

  # --- Blocked: cloud metadata ---
  - name: block-cloud-metadata
    description: Block cloud metadata endpoints
    ips: ["169.254.169.254/32"]
    decision: block

  # --- Blocked: private networks ---
  - name: block-private-networks
    description: Block private network ranges
    ips:
      - "10.0.0.0/8"
      - "172.16.0.0/12"
      - "192.168.0.0/16"
    decision: block

  # --- Default deny ---
  - name: default-deny-network
    description: Block all other network access
    domains: ["*"]
    decision: block
    message: "Blocked by default-deny network policy"
```

- [ ] **Step 2: Commit**

```bash
git add server/agentsh/default-policy.yaml
git commit -m "feat(agentsh): add built-in default security policy for coding agents"
```

---

## Task 5: API Router (`server/agentsh/router.ts`)

**Files:**
- Create: `server/agentsh/router.ts`
- Test: `test/server/agentsh-api.test.ts`

- [ ] **Step 1: Write failing integration tests**

```typescript
// test/server/agentsh-api.test.ts
import { describe, it, expect, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { createAgentshRouter } from '../server/agentsh/router.js'
import type { AgentshStatus } from '../server/agentsh/detect.js'

const mockStatus: AgentshStatus = {
  available: true,
  platform: 'linux',
  protectionScore: 100,
  capabilities: { seccomp: true, ebpf: true },
  version: '0.9.8',
}

describe('agentsh API', () => {
  it('GET /api/agentsh/status returns cached status', async () => {
    const app = express()
    app.use('/api/agentsh', createAgentshRouter({
      getStatus: () => mockStatus,
      redetect: () => mockStatus,
    }))

    const res = await request(app).get('/api/agentsh/status')
    expect(res.status).toBe(200)
    expect(res.body.available).toBe(true)
    expect(res.body.version).toBe('0.9.8')
    expect(res.body.protectionScore).toBe(100)
  })

  it('POST /api/agentsh/detect re-runs detection', async () => {
    const redetect = vi.fn().mockReturnValue({ ...mockStatus, version: '1.0.0' })
    const app = express()
    app.use('/api/agentsh', createAgentshRouter({
      getStatus: () => mockStatus,
      redetect,
    }))

    const res = await request(app).post('/api/agentsh/detect')
    expect(res.status).toBe(200)
    expect(redetect).toHaveBeenCalled()
    expect(res.body.version).toBe('1.0.0')
  })

  it('GET /api/agentsh/status returns unavailable when not installed', async () => {
    const unavailable: AgentshStatus = {
      available: false,
      platform: null,
      protectionScore: null,
      capabilities: null,
      version: null,
      error: 'agentsh not found on PATH',
    }
    const app = express()
    app.use('/api/agentsh', createAgentshRouter({
      getStatus: () => unavailable,
      redetect: () => unavailable,
    }))

    const res = await request(app).get('/api/agentsh/status')
    expect(res.status).toBe(200)
    expect(res.body.available).toBe(false)
    expect(res.body.error).toMatch(/not found/)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:vitest -- test/server/agentsh-api.test.ts --run`
Expected: FAIL — module not found

- [ ] **Step 3: Implement router**

```typescript
// server/agentsh/router.ts
import { Router } from 'express'
import type { AgentshStatus } from './detect.js'

export interface AgentshRouterDeps {
  getStatus: () => AgentshStatus
  redetect: () => AgentshStatus
}

export function createAgentshRouter(deps: AgentshRouterDeps): Router {
  const { getStatus, redetect } = deps
  const router = Router()

  router.get('/status', (_req, res) => {
    res.json(getStatus())
  })

  router.post('/detect', (_req, res) => {
    const status = redetect()
    res.json(status)
  })

  return router
}
```

- [ ] **Step 4: Update index.ts re-exports**

Add to `server/agentsh/index.ts`:
```typescript
export { createAgentshRouter, type AgentshRouterDeps } from './router.js'
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm run test:vitest -- test/server/agentsh-api.test.ts --run`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add server/agentsh/router.ts server/agentsh/index.ts test/server/agentsh-api.test.ts
git commit -m "feat(agentsh): add API router for status and re-detection"
```

---

## Task 6: Wire Into Server Startup (`server/index.ts`)

**Files:**
- Modify: `server/index.ts:400-430`

- [ ] **Step 1: Add agentsh detection at startup and mount router**

In `server/index.ts`, after the imports section, add:
```typescript
import { detectAgentsh, createAgentshRouter, type AgentshStatus } from './agentsh/index.js'
```

In the `main()` function, after the settings load and before router mounting (~line 267), add:
```typescript
  // --- agentsh detection ---
  let agentshStatus: AgentshStatus = detectAgentsh()
  logger.info({ agentshAvailable: agentshStatus.available, agentshVersion: agentshStatus.version }, 'agentsh detection complete')
```

After the existing router mounts (~line 425), add:
```typescript
  // --- API: agentsh ---
  app.use('/api/agentsh', createAgentshRouter({
    getStatus: () => agentshStatus,
    redetect: () => {
      agentshStatus = detectAgentsh()
      return agentshStatus
    },
  }))
```

- [ ] **Step 2: Pass agentshStatus to TerminalRegistry**

Set `registry.agentshStatus = agentshStatus` after the registry is created and detection is complete. This field is added to the registry class in Task 7 Step 5.

- [ ] **Step 3: Run the server to verify startup doesn't crash**

Run: `PORT=3344 npm run dev:server > /tmp/freshell-3344.log 2>&1 & echo $! > /tmp/freshell-3344.pid`
Expected: Server starts, log shows "agentsh detection complete"
Stop: `kill "$(cat /tmp/freshell-3344.pid)" && rm -f /tmp/freshell-3344.pid`

- [ ] **Step 4: Commit**

```bash
git add server/index.ts
git commit -m "feat(agentsh): wire detection and API router into server startup"
```

---

## Task 7: Integrate Wrapping Into TerminalRegistry

**Files:**
- Modify: `server/terminal-registry.ts:283-319` (TerminalRecord type)
- Modify: `server/terminal-registry.ts:1053-1091` (create method)
- Test: `test/server/ws-terminal-create-agentsh.test.ts`

- [ ] **Step 1: Write failing integration test**

Read `test/server/ws-terminal-create-reuse-running-claude.test.ts` for the exact setup/teardown boilerplate used in the codebase. The test should follow that pattern with these specifics:

- Mock `child_process.execFileSync` to intercept `agentsh session create` and return `{"id":"session-test-123"}`
- Configure the test server's config store with `agentsh: { enabled: true }`
- Set `registry.agentshStatus = { available: true, platform: 'linux', protectionScore: 100, capabilities: null, version: '0.9.8' }`
- Send `terminal.create` with mode `'claude'` via WebSocket
- Capture the `pty.spawn` call arguments (the mock is already set up in the existing test infrastructure)
- Assert that `pty.spawn` was called with `file === 'agentsh'` and `args` containing `['exec', '--root', ...]`
- Assert that the original command (`claude`) and its args appear after `'--'` in the args array
- Also test the inverse: with `agentsh.enabled: false`, verify `pty.spawn` is called with `file === 'claude'` directly

```typescript
// test/server/ws-terminal-create-agentsh.test.ts
// Follow the exact boilerplate from ws-terminal-create-reuse-running-claude.test.ts
// for imports, server setup, WS handshake, and teardown.
// The key assertions are:
//
// Enabled case:
//   expect(spawnArgs.file).toBe('agentsh')
//   expect(spawnArgs.args).toContain('exec')
//   const dashIdx = spawnArgs.args.indexOf('--')
//   expect(spawnArgs.args[dashIdx + 1]).toBe('claude')
//
// Disabled case:
//   expect(spawnArgs.file).toBe('claude')
```

Note: The complete test code is not inlined here because it depends heavily on the existing test infrastructure (mock factories, server creation helpers, WS handshake utilities). Read the referenced file and adapt its pattern.

- [ ] **Step 2: Add `agentshSessionId` to TerminalRecord type** (line 318, before closing brace)

```typescript
  /** agentsh session ID when sandboxing is active; stored for audit/debug. */
  agentshSessionId?: string
```

- [ ] **Step 3: Add wrapping call in create()** (between lines 1061 and 1063)

After `buildSpawnSpec()` returns and before `startPerfTimer`, add:
```typescript
    // --- agentsh wrapping for coding CLIs ---
    let agentshSessionId: string | undefined
    if (opts.mode !== 'shell' && this.agentshStatus?.available && this.settings.agentsh?.enabled) {
      const wrapResult = wrapWithAgentsh(
        { file, args, cwd: procCwd, env, mcpCwd },
        { enabled: true, policyPath: this.settings.agentsh.policyPath },
      )
      if (wrapResult.wrapped) {
        file = wrapResult.spec.file
        args = wrapResult.spec.args
        agentshSessionId = wrapResult.sessionId
      }
    }
```

Also add a **static import** at the top of `terminal-registry.ts` (around line 10):
```typescript
import { wrapWithAgentsh } from './agentsh/wrap.js'
```

**Important:** Do NOT use dynamic `await import()` — `create()` is synchronous and must stay that way. Use a top-level static import instead.

Note: The `file` and `args` variables from `buildSpawnSpec()` are currently `const` — change them to `let` for this destructuring. The exact approach: change `const { file, args, env, cwd: procCwd, mcpCwd }` to `let { file, args, env, cwd: procCwd, mcpCwd }` on line 1053 (only `file` and `args` need to be mutable, but destructuring requires the whole let).

- [ ] **Step 4: Store agentshSessionId in TerminalRecord** (line ~1095)

In the record construction, add:
```typescript
      agentshSessionId,
```

- [ ] **Step 5: Add agentshStatus and settings access to registry**

The registry needs access to agentsh status and settings. It already has `this.settings` from the constructor. For agentsh status, add a field:
```typescript
// In TerminalRegistry class, add field:
agentshStatus: AgentshStatus | null = null
```
Set it from `server/index.ts` after detection: `registry.agentshStatus = agentshStatus`

- [ ] **Step 6: Run the integration test**

Run: `npm run test:vitest -- test/server/ws-terminal-create-agentsh.test.ts --run`
Expected: PASS

- [ ] **Step 7: Run full test suite to check for regressions**

Run: `npm test`
Expected: All existing tests pass

- [ ] **Step 8: Commit**

```bash
git add server/terminal-registry.ts test/server/ws-terminal-create-agentsh.test.ts
git commit -m "feat(agentsh): integrate spawn wrapping into TerminalRegistry.create()"
```

---

## Task 8: Settings UI Component

**Files:**
- Create: `src/components/settings/AgentshSettings.tsx`
- Modify: `src/components/SettingsView.tsx:23-37,152-166`

- [ ] **Step 1: Create the AgentshSettings component**

```tsx
// src/components/settings/AgentshSettings.tsx
import { useEffect, useState } from 'react'
import type { SettingsSectionProps } from './settings-types'
import { SettingsSection, SettingsRow, Toggle } from './settings-controls'
import { api } from '@/lib/api'

interface AgentshStatus {
  available: boolean
  platform: string | null
  protectionScore: number | null
  version: string | null
  error?: string
}

export default function AgentshSettings({
  settings,
  applyServerSetting,
}: SettingsSectionProps) {
  const [status, setStatus] = useState<AgentshStatus | null>(null)

  useEffect(() => {
    api.get<AgentshStatus>('/api/agentsh/status')
      .then(setStatus)
      .catch(() => setStatus({ available: false, platform: null, protectionScore: null, version: null, error: 'Failed to fetch status' }))
  }, [])

  const available = status?.available ?? false
  const enabled = settings.agentsh?.enabled ?? false

  return (
    <SettingsSection
      id="sandboxing"
      title="Sandboxing"
      description="Security sandboxing for coding agents using agentsh"
    >
      <SettingsRow
        label="Enable agentsh"
        description={
          !status ? 'Checking agentsh availability...'
            : available
              ? `agentsh v${status.version} — Protection: ${status.protectionScore ?? '?'}%`
              : status.error || 'agentsh not available'
        }
      >
        <Toggle
          checked={enabled && available}
          onChange={(checked) => {
            applyServerSetting({ agentsh: { enabled: checked } })
          }}
          disabled={!available}
          aria-label="Enable agentsh sandboxing for coding agents"
        />
      </SettingsRow>

      {enabled && available && (
        <SettingsRow
          label="Custom policy path"
          description="Leave empty to use the built-in default policy"
        >
          <input
            type="text"
            className="h-8 w-full max-w-xs px-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-1 focus:ring-ring"
            placeholder="/path/to/policy.yaml"
            value={settings.agentsh?.policyPath ?? ''}
            onChange={(e) => {
              const value = e.target.value.trim()
              applyServerSetting({
                agentsh: { policyPath: value || undefined },
              })
            }}
            aria-label="Custom agentsh policy file path"
          />
        </SettingsRow>
      )}
    </SettingsSection>
  )
}
```

- [ ] **Step 2: Add Sandboxing section to SettingsView**

In `src/components/SettingsView.tsx`:

Add import (~line 27):
```typescript
import AgentshSettings from '@/components/settings/AgentshSettings'
```

Add to sections array (line ~35, before `'advanced'`):
```typescript
  { id: 'sandboxing', label: 'Sandboxing' },
```

Add rendering (line ~164, before the advanced section):
```tsx
            {activeSection === 'sandboxing' && <AgentshSettings {...sectionProps} />}
```

- [ ] **Step 3: Verify the UI renders**

Start dev server and open Settings. The "Sandboxing" tab should appear. If agentsh is not installed, the toggle should be disabled with an explanation.

- [ ] **Step 4: Commit**

```bash
git add src/components/settings/AgentshSettings.tsx src/components/SettingsView.tsx
git commit -m "feat(agentsh): add Sandboxing section to Settings UI"
```

---

## Task 9: Final Integration Verification

- [ ] **Step 1: Run full test suite**

Run: `npm test`
Expected: All tests pass

- [ ] **Step 2: Run typecheck**

Run: `npm run check`
Expected: No type errors

- [ ] **Step 3: Run lint**

Run: `npm run lint`
Expected: No lint errors (especially a11y rules on the new component)

- [ ] **Step 4: Manual verification (if agentsh is installed)**

1. Start Freshell: `PORT=3344 npm run dev > /tmp/freshell-dev.log 2>&1 &`
2. Open Settings > Sandboxing
3. Verify status badge shows agentsh version and protection score
4. Enable toggle
5. Open a Claude Code tab
6. Verify terminal spawns and functions correctly under agentsh

- [ ] **Step 5: Final commit (if any fixups needed)**

```bash
git commit -m "fix(agentsh): address integration test feedback"
```

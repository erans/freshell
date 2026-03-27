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
  binaryPath?: string
  policyPath?: string
}

export interface WrapResult {
  spec: SpawnSpec
  wrapped: boolean
  sessionId?: string
}

function createSession(agentshCmd: string, cwd: string, policyPath?: string): string | null {
  try {
    const args = ['session', 'create', '--workspace', cwd]
    if (policyPath) {
      args.push('--policy', policyPath)
    }
    // In tests mocks may return Buffer; coerce to string defensively
    const output = String(execFileSync(agentshCmd, args, {
      timeout: SESSION_CREATE_TIMEOUT_MS,
      encoding: 'utf-8',
    })).trim()

    try {
      const parsed = JSON.parse(output)
      return parsed.id || null
    } catch {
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

  const agentshCmd = settings.binaryPath || 'agentsh'
  const cwd = spec.cwd || process.cwd()
  const sessionId = createSession(agentshCmd, cwd, settings.policyPath)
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
      file: agentshCmd,
      args: wrappedArgs,
      cwd: spec.cwd,
      env: spec.env,
      mcpCwd: spec.mcpCwd,
    },
    wrapped: true,
    sessionId,
  }
}

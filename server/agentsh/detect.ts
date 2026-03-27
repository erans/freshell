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
    const result = execFileSync(cmd, args, {
      timeout: DETECT_TIMEOUT_MS,
      encoding: 'utf-8',
    })
    // In tests mocks may return Buffer; coerce to string defensively
    return String(result).trim()
  } catch {
    return null
  }
}

function parseVersion(output: string): string | null {
  const match = output.match(/(\d+\.\d+\.\d+)/)
  return match ? match[1] : null
}

function parseDetectOutput(output: string): Pick<AgentshStatus, 'platform' | 'protectionScore' | 'capabilities'> {
  const platform = output.match(/Platform:\s*(\S+)/i)?.[1] ?? null
  const scoreMatch = output.match(/Protection Score:\s*(\d+)%/i)
  const protectionScore = scoreMatch ? parseInt(scoreMatch[1], 10) : null

  const capabilities: Record<string, boolean> = {}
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

  const versionOutput = tryExec('agentsh', ['--version'])
  const version = versionOutput ? parseVersion(versionOutput) : null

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

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { wrapWithAgentsh, type SpawnSpec, type AgentshSettings } from '../../../../server/agentsh/wrap.js'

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

  it('uses custom binaryPath for session create and exec', () => {
    mockExecFileSync.mockReturnValue(
      Buffer.from('{"id":"session-custom"}\n') as any,
    )
    const settings: AgentshSettings = { enabled: true, binaryPath: '/opt/agentsh/bin/agentsh' }
    const result = wrapWithAgentsh(baseSpec, settings)
    expect(result.wrapped).toBe(true)
    expect(result.spec.file).toBe('/opt/agentsh/bin/agentsh')
    expect(mockExecFileSync).toHaveBeenCalledWith(
      '/opt/agentsh/bin/agentsh',
      expect.arrayContaining(['session', 'create']),
      expect.any(Object),
    )
  })
})

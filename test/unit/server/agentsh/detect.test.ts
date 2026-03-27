import { describe, it, expect, vi, beforeEach } from 'vitest'
import { detectAgentsh, type AgentshStatus } from '../../../../server/agentsh/detect.js'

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
    let callCount = 0
    mockExecFileSync.mockImplementation((cmd: string, args?: readonly string[]) => {
      callCount++
      if (args?.[0] === 'agentsh') {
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

  it('returns available:true with zero protection on non-Linux platform', () => {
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

  it('uses custom binaryPath when provided', () => {
    mockExecFileSync.mockImplementation((cmd: string, args?: readonly string[]) => {
      if (cmd === '/opt/agentsh/bin/agentsh' && args?.includes('--version')) {
        return Buffer.from('agentsh version 1.0.0\n')
      }
      if (cmd === '/opt/agentsh/bin/agentsh' && args?.includes('detect')) {
        return Buffer.from('Platform: linux\nSecurity Mode: full\nProtection Score: 100%\n')
      }
      throw new Error('unexpected call')
    })
    const status = detectAgentsh('/opt/agentsh/bin/agentsh')
    expect(status.available).toBe(true)
    expect(status.version).toBe('1.0.0')
  })

  it('returns error when custom binaryPath does not exist', () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    const status = detectAgentsh('/nonexistent/agentsh')
    expect(status.available).toBe(false)
    expect(status.error).toMatch(/not found at \/nonexistent\/agentsh/)
  })
})

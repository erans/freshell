import { describe, it, expect, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { createAgentshRouter } from '../../server/agentsh/router.js'
import type { AgentshStatus } from '../../server/agentsh/detect.js'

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

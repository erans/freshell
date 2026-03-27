import { Router } from 'express'
import type { AgentshStatus } from './detect.js'

export interface AgentshRouterDeps {
  getStatus: () => AgentshStatus
  redetect: () => AgentshStatus | Promise<AgentshStatus>
}

export function createAgentshRouter(deps: AgentshRouterDeps): Router {
  const { getStatus, redetect } = deps
  const router = Router()

  router.get('/status', (_req, res) => {
    res.json(getStatus())
  })

  router.post('/detect', async (_req, res) => {
    const status = await redetect()
    res.json(status)
  })

  return router
}

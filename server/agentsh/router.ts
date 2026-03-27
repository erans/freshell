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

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

  const refetchStatus = () => {
    api.get<AgentshStatus>('/api/agentsh/status')
      .then(setStatus)
      .catch(() => setStatus({ available: false, platform: null, protectionScore: null, version: null, error: 'Failed to fetch status' }))
  }

  useEffect(refetchStatus, [])

  const available = status?.available ?? false
  const enabled = settings.agentsh?.enabled ?? false

  return (
    <SettingsSection
      id="sandboxing"
      title="Sandboxing"
      description="Security sandboxing for coding agents using agentsh"
    >
      <SettingsRow
        label="agentsh binary path"
        description="Leave empty to use agentsh from PATH"
      >
        <input
          type="text"
          className="h-8 w-full max-w-xs px-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-1 focus:ring-ring"
          placeholder="agentsh (from PATH)"
          value={settings.agentsh?.binaryPath ?? ''}
          onChange={(e) => {
            const value = e.target.value.trim()
            applyServerSetting({
              agentsh: { binaryPath: value || undefined },
            })
          }}
          aria-label="Path to agentsh binary"
        />
      </SettingsRow>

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

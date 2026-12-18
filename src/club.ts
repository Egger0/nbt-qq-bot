import type { QqCommand } from './qq-bot.ts'

type ClubCommand =
  | Exclude<QqCommand, { kind: 'stardust_spin' }>
  | { kind: 'stardust_spin'; messageId: string }

type ClubAction =
  | { action: 'claim' | 'release-welcome'; id: string }
  | { action: 'welcome'; id: string; member: string }
  | { action: 'command'; member: string; command: ClubCommand; avatar?: string }
  | { action: 'fill-avatar'; member: string; avatar: string }
  | {
      action: 'chat-reward'
      id: string
      member: string
      contentHash: string
      sentAt?: number
      avatar?: string
    }
  | { action: 'today' }

export type ClubService = { fetch(request: Request): Promise<Response> }

export async function clubRequest(
  service: ClubService,
  group: string,
  action: ClubAction,
  accept?: 'image/png',
) {
  const response = await service.fetch(
    new Request('https://nbt.internal/api/qq/club-service', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(accept ? { accept } : {}) },
      body: JSON.stringify({ group, ...action }),
    }),
  )
  if (!response.ok && response.status !== 409) {
    await response.body?.cancel()
    throw new Error(`Club service ${action.action} failed with HTTP ${response.status}`)
  }
  return response
}

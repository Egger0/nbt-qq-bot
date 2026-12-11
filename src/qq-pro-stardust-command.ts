export type QqProStardustCommand =
  | { kind: 'pro_stardust_list' }
  | { kind: 'pro_stardust_accuracy' }
  | {
      kind: 'pro_stardust_pick'
      matchId: number
      winnerSide: 'A' | 'B'
      stake: number
    }
  | { kind: 'pro_stardust_help' }

export function qqProStardustCommand(command: string): QqProStardustCommand | null {
  if (command === '星尘竞猜') return { kind: 'pro_stardust_list' }
  if (command === '赛事竞猜榜' || command === '竞猜榜') return { kind: 'pro_stardust_accuracy' }
  const pick = /^星尘竞猜 #?([1-9]\d{0,8}) ([AB]) ([1-9]\d*)$/i.exec(command)
  if (pick)
    return {
      kind: 'pro_stardust_pick',
      matchId: Number(pick[1]),
      winnerSide: pick[2]?.toUpperCase() === 'A' ? 'A' : 'B',
      stake: Math.min(Number(pick[3]), Number.MAX_SAFE_INTEGER),
    }
  if (command.startsWith('星尘竞猜 ')) return { kind: 'pro_stardust_help' }
  return null
}

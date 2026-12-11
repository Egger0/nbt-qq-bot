import { createHmac } from 'node:crypto'
import { qqCommand } from './qq-bot.ts'

const graphemes = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })

export function chatActivityHash(content: string, secret: string) {
  const plain = content
    .replace(/<@!?[^>]+>/g, '')
    .trim()
    .normalize('NFKC')
  if (plain.startsWith('/') || qqCommand(plain)) return null

  const parts = plain.split(/(<faceType=\d+,faceId="[^"]*",ext="[^"]*">)/g)
  const units = parts.flatMap((part, index) =>
    index % 2
      ? [part]
      : Array.from(graphemes.segment(part.toLowerCase()), ({ segment }) => segment).filter(
          segment =>
            /[\p{Letter}\p{Number}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(segment),
        ),
  )
  if (units.length <= 5) return null
  return createHmac('sha256', secret).update(JSON.stringify(units)).digest('hex')
}

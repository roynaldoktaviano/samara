import { NextRequest, NextResponse } from 'next/server'
import type { Prisma, WhatsappBrand } from '@prisma/client'
import { getDb } from '@/lib/get-db'
import { marketingSession } from '@/lib/marketing-auth'
import { WHATSAPP_BRANDS } from '@/lib/whatsapp-brands'

// Marketing › Comments (Contacts tab): public comments on the brands' Facebook / Instagram posts / ads
// (SocialComment, src/lib/social-comments.ts). ?brand=&search=&author=&page=&limit=
//   author: exact commenter name (deep link from a "Commenter" row in All contacts)
export async function GET(req: NextRequest) {
  const session = await marketingSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  const sp = req.nextUrl.searchParams
  const page = Math.max(1, parseInt(sp.get('page') ?? '1') || 1)
  const limit = Math.min(Math.max(parseInt(sp.get('limit') ?? '50') || 50, 1), 200)
  const brandParam = sp.get('brand')
  const brand = brandParam && (WHATSAPP_BRANDS as readonly string[]).includes(brandParam) ? brandParam as WhatsappBrand : null
  const search = sp.get('search')?.trim()
  const author = sp.get('author')?.trim()

  const where: Prisma.SocialCommentWhereInput = {
    ...(brand && { brand }),
    ...(author && { authorName: { equals: author, mode: 'insensitive' } }),
    ...(search && { OR: [
      { authorName: { contains: search, mode: 'insensitive' } },
      { message: { contains: search, mode: 'insensitive' } },
      { postText: { contains: search, mode: 'insensitive' } },
    ] }),
  }
  const [rows, total, byBrand] = await Promise.all([
    db.socialComment.findMany({
      where, orderBy: { commentedAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      select: {
        id: true, source: true, platform: true, brand: true, commentId: true, postId: true, parentId: true,
        postUrl: true, postText: true, postImageUrl: true, isAd: true, authorId: true, authorName: true,
        message: true, mediaUrl: true, commentedAt: true, removedAt: true, freshchatConversationId: true,
        lead: { select: { id: true, name: true, deletedAt: true } },
      },
    }),
    db.socialComment.count({ where }),
    db.socialComment.groupBy({ by: ['brand'], _count: { _all: true } }),
  ])
  return NextResponse.json({
    rows: rows.map(({ lead, ...r }) => ({ ...r, lead: lead && !lead.deletedAt ? { id: lead.id, name: lead.name } : null })),
    total,
    counts: Object.fromEntries(byBrand.map(g => [g.brand ?? 'NONE', g._count._all])),
  })
}

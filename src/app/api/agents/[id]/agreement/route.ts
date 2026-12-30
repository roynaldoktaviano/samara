import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getDb } from '@/lib/get-db'
import { buildAgentAgreementPdf } from '@/lib/agent-agreement-pdf'

// The blank agreement for this agent to sign: Commission Based → Agent Agreement,
// Reseller → Tour Package Wholesale Agreement. (The signed upload is served by ../contract.)
export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await getDb(session)
  try {
    const { id } = await params
    const agent = await db.agent.findUnique({
      where: { id },
      select: { name: true, agentType: true, address: true, email: true, country: true },
    })
    if (!agent) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const pdf = await buildAgentAgreementPdf(agent)
    const [y, m, d] = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Makassar' }).split('-')
    const filename = `${agent.name.replace(/[^a-zA-Z0-9]/g, '_')}_Contract_${d}-${m}-${y}.pdf`
    return new NextResponse(Buffer.from(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    console.error('Error generating agent agreement:', error)
    return NextResponse.json({ error: 'Failed to generate agreement' }, { status: 500 })
  }
}

import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { hrAccessRole, roleMatches } from '@/lib/role-utils'
import { requirePayrollUnlock } from '@/lib/payroll-unlock'
import { HR_SIGNATURE_PNG_BASE64 } from '@/lib/hr-signature.server'

const ALLOWED = ['OWNER', 'HR', 'FINANCE']

// The HR signature image for printed payslips — same gate as the payslip data itself
// (entries/[entryId] GET), so the signature can't be fetched without payroll access.
export async function GET() {
  const session = await getServerSession(authOptions)
  const role = hrAccessRole(session?.user)
  if (!session?.user?.id || !roleMatches(role, ALLOWED)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const locked = await requirePayrollUnlock(session)
  if (locked) return locked
  return new NextResponse(Buffer.from(HR_SIGNATURE_PNG_BASE64, 'base64'), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' },
  })
}

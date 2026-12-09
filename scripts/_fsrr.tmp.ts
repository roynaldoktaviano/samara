import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
const q = (s: string) => db.$queryRawUnsafe<any[]>(s)
async function main() {
  console.log('== FS contacts created since 12-07, owner in FS, ERP person + owner + how assigned')
  console.table(await q(`
    select to_char(fc."fsCreatedAt",'MM-DD HH24:MI') created, left(coalesce(fc.name,fc.email),26) name, fc."ownerFsId" is not null fs_owner,
      fc.raw->'custom_field'->>'cf_trip_type' is not null form,
      coalesce(l.id, fc."customerId") is not null in_erp, u.name erp_owner,
      (select string_agg(distinct a.reason::text, ',') from "LeadAssignmentLog" a where a."leadId"=l.id) assign,
      (select count(*)::int from "Deal" d where d."leadId"=l.id and d."createdAt" > now()-interval '3 days') new_deals,
      (select count(*)::int from "Inquiry" i where i."leadId"=l.id and i."createdAt" > fc."fsCreatedAt" - interval '1 hour') inq
    from "FreshsalesContact" fc left join "Lead" l on l.id=fc."leadId" left join "User" u on u.id=l."ownerId"
    where fc."fsCreatedAt" > '2026-12-07' and not fc."isDeleted" order by fc."fsCreatedAt"`))
  console.log('== FS deals created since 12-07 and whether ERP has them')
  console.table(await q(`
    select to_char(d."fsCreatedAt",'MM-DD HH24:MI') created, left(d.name,40) name, d."ownerFsId" is not null fs_owner,
      exists(select 1 from "Deal" e where e."freshsalesDealId"=d.id) in_erp
    from "FreshsalesDeal" d where d."fsCreatedAt" > '2026-12-07' order by d."fsCreatedAt"`).catch(e => [{ err: String(e).slice(0, 300) }]))
  console.log(await q(`select entity, "finishedAt" from "FreshsalesSyncState" where entity like 'erp%'`))
}
main().finally(() => db.$disconnect())

-- Siloina: Lead Magnet + Subscribers tables only (taken from the full schema diff). Additive.

CREATE TABLE "NewsletterSubscriber" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "brand" TEXT,
    "source" TEXT NOT NULL DEFAULT 'NEWSLETTER',
    "subscribedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consent" BOOLEAN NOT NULL DEFAULT true,
    "consentText" TEXT,
    "website" TEXT,
    "pageUrl" TEXT,
    "formId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUBSCRIBED',
    "unsubscribedAt" TIMESTAMP(3),
    "isJunk" BOOLEAN NOT NULL DEFAULT false,
    "junkReason" TEXT,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NewsletterSubscriber_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LeadMagnetTemplate" (
    "id" TEXT NOT NULL,
    "brand" "WhatsappBrand" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "senderName" TEXT,
    "senderTitle" TEXT,
    "senderEmail" TEXT,
    "senderPhone" TEXT,
    "replyTo" TEXT,
    "heroImageUrl" TEXT,
    "websiteUrl" TEXT,
    "instagramUrl" TEXT,
    "whatsappUrl" TEXT,
    "companyAddress" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadMagnetTemplate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LeadMagnetDestination" (
    "id" TEXT NOT NULL,
    "brand" "WhatsappBrand" NOT NULL,
    "name" TEXT NOT NULL,
    "urlMatch" TEXT NOT NULL,
    "destinationId" TEXT,
    "pdfUrl" TEXT,
    "pdfTitle" TEXT,
    "pdfSizeBytes" INTEGER,
    "pdfPages" INTEGER,
    "heroImageUrl" TEXT,
    "subject" TEXT,
    "html" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadMagnetDestination_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LeadMagnetSend" (
    "id" TEXT NOT NULL,
    "subscriberId" TEXT,
    "leadId" TEXT,
    "customerId" TEXT,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "brand" "WhatsappBrand" NOT NULL,
    "destinationRuleId" TEXT,
    "destinationName" TEXT,
    "pageUrl" TEXT,
    "ownerId" TEXT,
    "conversationId" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "dealId" TEXT,
    "resendId" TEXT,
    "pdfUrl" TEXT,
    "openedAt" TIMESTAMP(3),
    "openCount" INTEGER NOT NULL DEFAULT 0,
    "downloadedAt" TIMESTAMP(3),
    "lastDownloadedAt" TIMESTAMP(3),
    "downloadCount" INTEGER NOT NULL DEFAULT 0,
    "tracking" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadMagnetSend_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NewsletterSubscriber_email_key" ON "NewsletterSubscriber"("email");

CREATE INDEX "NewsletterSubscriber_status_idx" ON "NewsletterSubscriber"("status");

CREATE INDEX "NewsletterSubscriber_brand_idx" ON "NewsletterSubscriber"("brand");

CREATE INDEX "NewsletterSubscriber_subscribedAt_idx" ON "NewsletterSubscriber"("subscribedAt");

CREATE UNIQUE INDEX "LeadMagnetTemplate_brand_key" ON "LeadMagnetTemplate"("brand");

CREATE INDEX "LeadMagnetDestination_brand_idx" ON "LeadMagnetDestination"("brand");

CREATE INDEX "LeadMagnetSend_email_idx" ON "LeadMagnetSend"("email");

CREATE INDEX "LeadMagnetSend_resendId_idx" ON "LeadMagnetSend"("resendId");

CREATE INDEX "LeadMagnetSend_leadId_idx" ON "LeadMagnetSend"("leadId");

CREATE INDEX "LeadMagnetSend_status_idx" ON "LeadMagnetSend"("status");

CREATE INDEX "LeadMagnetSend_createdAt_idx" ON "LeadMagnetSend"("createdAt");

ALTER TABLE "LeadMagnetSend" ADD CONSTRAINT "LeadMagnetSend_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

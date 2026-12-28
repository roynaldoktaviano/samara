// Client-safe metadata for per-tenant secrets — no crypto/DB imports, so this
// can be imported from 'use client' pages. Actual read/write logic (which needs
// Node's crypto module and the central DB) lives in src/lib/tenant-secrets.ts.

export type TenantSecretKey =
  | 'freshsalesApiKey'
  | 'freshsalesDomain'
  | 'resendApiKey'
  | 'resendWebhookSecret'
  | 'cf7WebhookSecret'
  | 'pageviewWebhookSecret'
  | 'pageviewAllowedDomains'
  | 'tripSheetGoogleSheetId'
  | 'googleAdsConversionsSheetId'
  | 'googleOfflineFeedSheetId'
  | 'googleOfflineStagesSheetId'
  | 'googleOfflineBookingSheetId'
  | 'googleOfflineMischiefStagesSheetId'
  | 'googleOfflineMischiefBookingSheetId'
  | 'googleOfflineOtiumStagesSheetId'
  | 'googleOfflineOtiumBookingSheetId'
  | 'googleOfflineSiloinaStagesSheetId'
  | 'googleOfflineSiloinaBookingSheetId'
  | 'whatsappSamaraPhoneNumberId'
  | 'whatsappSamaraApiToken'
  | 'whatsappMischiefPhoneNumberId'
  | 'whatsappMischiefApiToken'
  | 'whatsappOtiumPhoneNumberId'
  | 'whatsappOtiumApiToken'
  | 'whatsappSamaraWabaId'
  | 'whatsappSamaraReceiveOnlyPhoneNumberIds'
  | 'whatsappMischiefWabaId'
  | 'whatsappOtiumWabaId'
  | 'whatsappSiloinaPhoneNumberId'
  | 'whatsappSiloinaApiToken'
  | 'whatsappSiloinaWabaId'
  | 'whatsappWebhookSecret'
  | 'whatsappAppSecret'
  | 'whatsappMischiefWebhookSecret'
  | 'whatsappMischiefAppSecret'
  | 'whatsappOtiumWebhookSecret'
  | 'whatsappOtiumAppSecret'
  | 'emailInboxWebhookSecret'
  | 'emailInboxFromAddress'
  | 'emailInboxReplyToAddress'
  | 'emailSmtpHost'
  | 'metaLeadsWebhookSecret'
  | 'metaLeadsPageToken'
  | 'metaLeadsAppSecret'
  | 'metaDmVerifyToken'
  | 'metaDmAppSecret'
  | 'metaDmMischiefVerifyToken'
  | 'metaDmMischiefAppSecret'
  | 'metaDmOtiumVerifyToken'
  | 'metaDmOtiumAppSecret'
  | 'metaDmSamaraPageId'
  | 'metaDmSamaraIgAccountId'
  | 'metaDmSamaraPageToken'
  | 'metaDmMischiefPageId'
  | 'metaDmMischiefIgAccountId'
  | 'metaDmMischiefPageToken'
  | 'metaDmOtiumPageId'
  | 'metaDmOtiumIgAccountId'
  | 'metaDmOtiumPageToken'
  | 'metaDmSiloinaPageId'
  | 'metaDmSiloinaIgAccountId'
  | 'metaDmSiloinaPageToken'
  | 'metaDmAppId'
  | 'metaDmLoginConfigId'
  | 'metaDmSamaraPageName'
  | 'metaDmMischiefPageName'
  | 'metaDmOtiumPageName'
  | 'metaDmSiloinaPageName'
  | 'igLoginAppId'
  | 'igLoginAppSecret'
  | 'igLoginMischiefAppId'
  | 'igLoginMischiefAppSecret'
  | 'igLoginOtiumAppId'
  | 'igLoginOtiumAppSecret'
  | 'igLoginSamaraToken'
  | 'igLoginSamaraTokenExpiresAt'
  | 'igLoginSamaraUsername'
  | 'igLoginMischiefToken'
  | 'igLoginMischiefTokenExpiresAt'
  | 'igLoginMischiefUsername'
  | 'igLoginOtiumToken'
  | 'igLoginOtiumTokenExpiresAt'
  | 'igLoginOtiumUsername'
  | 'igLoginSiloinaToken'
  | 'igLoginSiloinaTokenExpiresAt'
  | 'igLoginSiloinaUsername'
  | 'metaAdsAccessToken'
  | 'metaAdsSamaraAccountIds'
  | 'metaAdsMischiefAccountIds'
  | 'metaAdsOtiumAccountIds'
  | 'metaAdsSiloinaAccountIds'
  | 'googleAdsDeveloperToken'
  | 'googleAdsClientId'
  | 'googleAdsClientSecret'
  | 'googleAdsRefreshToken'
  | 'googleAdsLoginCustomerId'
  | 'googleAdsSamaraCustomerIds'
  | 'googleAdsMischiefCustomerIds'
  | 'googleAdsOtiumCustomerIds'
  | 'googleAdsSiloinaCustomerIds'
  | 'flywireApiKey'
  | 'flywireSharedSecret'
  | 'flywireRecipientId'
  | 'flywireEnvironment'

export interface TenantSecrets {
  freshsalesApiKey?: string
  freshsalesDomain?: string
  resendApiKey?: string
  resendWebhookSecret?: string
  cf7WebhookSecret?: string
  pageviewWebhookSecret?: string
  pageviewAllowedDomains?: string
  tripSheetGoogleSheetId?: string
  googleAdsConversionsSheetId?: string
  googleOfflineFeedSheetId?: string
  googleOfflineStagesSheetId?: string
  googleOfflineBookingSheetId?: string
  googleOfflineMischiefStagesSheetId?: string
  googleOfflineMischiefBookingSheetId?: string
  googleOfflineOtiumStagesSheetId?: string
  googleOfflineOtiumBookingSheetId?: string
  googleOfflineSiloinaStagesSheetId?: string
  googleOfflineSiloinaBookingSheetId?: string
  whatsappSamaraPhoneNumberId?: string
  whatsappSamaraApiToken?: string
  whatsappMischiefPhoneNumberId?: string
  whatsappMischiefApiToken?: string
  whatsappOtiumPhoneNumberId?: string
  whatsappOtiumApiToken?: string
  whatsappSamaraWabaId?: string
  whatsappSamaraReceiveOnlyPhoneNumberIds?: string
  whatsappMischiefWabaId?: string
  whatsappOtiumWabaId?: string
  whatsappSiloinaPhoneNumberId?: string
  whatsappSiloinaApiToken?: string
  whatsappSiloinaWabaId?: string
  whatsappWebhookSecret?: string
  whatsappAppSecret?: string
  whatsappMischiefWebhookSecret?: string
  whatsappMischiefAppSecret?: string
  whatsappOtiumWebhookSecret?: string
  whatsappOtiumAppSecret?: string
  emailInboxWebhookSecret?: string
  emailInboxFromAddress?: string
  emailInboxReplyToAddress?: string
  emailSmtpHost?: string
  metaLeadsWebhookSecret?: string
  metaLeadsPageToken?: string
  metaLeadsAppSecret?: string
  metaDmVerifyToken?: string
  metaDmAppSecret?: string
  metaDmMischiefVerifyToken?: string
  metaDmMischiefAppSecret?: string
  metaDmOtiumVerifyToken?: string
  metaDmOtiumAppSecret?: string
  metaDmSamaraPageId?: string
  metaDmSamaraIgAccountId?: string
  metaDmSamaraPageToken?: string
  metaDmMischiefPageId?: string
  metaDmMischiefIgAccountId?: string
  metaDmMischiefPageToken?: string
  metaDmOtiumPageId?: string
  metaDmOtiumIgAccountId?: string
  metaDmOtiumPageToken?: string
  metaDmSiloinaPageId?: string
  metaDmSiloinaIgAccountId?: string
  metaDmSiloinaPageToken?: string
  metaDmAppId?: string
  metaDmLoginConfigId?: string
  metaDmSamaraPageName?: string
  metaDmMischiefPageName?: string
  metaDmOtiumPageName?: string
  metaDmSiloinaPageName?: string
  igLoginAppId?: string
  igLoginAppSecret?: string
  igLoginMischiefAppId?: string
  igLoginMischiefAppSecret?: string
  igLoginOtiumAppId?: string
  igLoginOtiumAppSecret?: string
  igLoginSamaraToken?: string
  igLoginSamaraTokenExpiresAt?: string
  igLoginSamaraUsername?: string
  igLoginMischiefToken?: string
  igLoginMischiefTokenExpiresAt?: string
  igLoginMischiefUsername?: string
  igLoginOtiumToken?: string
  igLoginOtiumTokenExpiresAt?: string
  igLoginOtiumUsername?: string
  igLoginSiloinaToken?: string
  igLoginSiloinaTokenExpiresAt?: string
  igLoginSiloinaUsername?: string
  metaAdsAccessToken?: string
  metaAdsSamaraAccountIds?: string
  metaAdsMischiefAccountIds?: string
  metaAdsOtiumAccountIds?: string
  metaAdsSiloinaAccountIds?: string
  googleAdsDeveloperToken?: string
  googleAdsClientId?: string
  googleAdsClientSecret?: string
  googleAdsRefreshToken?: string
  googleAdsLoginCustomerId?: string
  googleAdsSamaraCustomerIds?: string
  googleAdsMischiefCustomerIds?: string
  googleAdsOtiumCustomerIds?: string
  googleAdsSiloinaCustomerIds?: string
  flywireApiKey?: string
  flywireSharedSecret?: string
  flywireRecipientId?: string
  flywireEnvironment?: string
}

export const TENANT_SECRET_DEFINITIONS: {
  key: TenantSecretKey
  label: string
  description: string
  envFallback: string
  // Written by the app itself (e.g. Instagram Login's Connect flow) — not shown in the editor.
  managed?: boolean
}[] = [
  { key: 'freshsalesApiKey', label: 'Freshsales API Key', description: 'Used to import CRM contacts as Leads/Guests', envFallback: 'FRESHSALES_API_KEY' },
  { key: 'freshsalesDomain', label: 'Freshsales Domain', description: 'e.g. yourcompany.myfreshworks.com/crm/sales', envFallback: 'FRESHSALES_DOMAIN' },
  { key: 'resendApiKey', label: 'Resend API Key', description: 'Sends marketing campaigns and newsletters', envFallback: 'RESEND_API_KEY' },
  { key: 'resendWebhookSecret', label: 'Resend Webhook Signing Secret', description: 'Verifies open/click/bounce events from Resend', envFallback: 'RESEND_WEBHOOK_SECRET' },
  { key: 'cf7WebhookSecret', label: 'Website Form Webhook Secret', description: 'Shared secret the WordPress server sends with each form submission (X-Webhook-Secret header) — keep it server-side only, never in browser JS', envFallback: 'CF7_WEBHOOK_SECRET' },
  { key: 'pageviewWebhookSecret', label: 'Website Pageview Tracker Secret', description: 'Secret the WordPress server sends (X-Webhook-Secret header) when forwarding page views — keep it server-side only, never in page source. Must differ from the Website Form Webhook Secret. Empty = every pageview rejected', envFallback: 'PAGEVIEW_WEBHOOK_SECRET' },
  { key: 'pageviewAllowedDomains', label: 'Website Pageview Allowed Domains', description: 'Comma-separated website domains the page-view tracker may report from, e.g. samaraliveaboard.com, otiumyacht.com — subdomains included. Pageviews from any other site are rejected. Empty = any domain accepted', envFallback: 'PAGEVIEW_ALLOWED_DOMAINS' },
  { key: 'tripSheetGoogleSheetId', label: 'Trip Sheet Google Sheet ID', description: "This tenant's own spreadsheet for trip sheet sync", envFallback: 'TRIP_SHEET_GOOGLE_SHEET_ID' },
  { key: 'googleAdsConversionsSheetId', label: 'Google Ads Conversions Sheet ID', description: 'Spreadsheet auto-synced with confirmed-deposit bookings, set as a Google Sheets source on a Google Ads conversion action', envFallback: 'GOOGLE_ADS_CONVERSIONS_SHEET_ID' },
  { key: 'googleOfflineFeedSheetId', label: 'Google Offline Feed Sheet ID (CRM stages)', description: 'Spreadsheet the ERP rewrites daily at 05:45 and 06:15 WITA (handover box schedule) with the go-live offline feed: one tab per brand (AC / INV / Booking rows, Data Manager column names), Stage unknown, Excluded, Pending changes, Meta (draft). Point Data Manager at it on switch day', envFallback: 'GOOGLE_OFFLINE_FEED_SHEET_ID' },
  { key: 'googleOfflineStagesSheetId', label: 'Offline Conversions — Stages Sheet ID', description: 'Company-Drive sheet (tab "Stages", 13 columns) the ERP appends AC / Invoice conversion rows to daily at 00:00 WITA; Data Manager pulls it 01:00–03:00. Shared as Editor with the erp-sheets-writer service account. Writes only when OFFLINE_SHEETS_ENABLED=1. src/lib/ad-offline-sheets.ts', envFallback: 'GOOGLE_OFFLINE_STAGES_SHEET_ID' },
  { key: 'googleOfflineBookingSheetId', label: 'Offline Conversions — Booking Sheet ID', description: 'Company-Drive sheet (tab "Booking", 12 columns) the ERP appends "CRM - Booking won" rows to daily at 00:00 WITA. Same service account / switch as the Stages sheet', envFallback: 'GOOGLE_OFFLINE_BOOKING_SHEET_ID' },
  { key: 'googleOfflineMischiefStagesSheetId', label: 'Offline Conversions — Mischief Stages Sheet ID', description: 'Like the Stages sheet, for Mischief-brand deals only (AC_PC / INV_PC, Order IDs mischief-…). Samara deals stay in the Samara sheets. Same service account / switch', envFallback: 'GOOGLE_OFFLINE_MISCHIEF_STAGES_SHEET_ID' },
  { key: 'googleOfflineMischiefBookingSheetId', label: 'Offline Conversions — Mischief Booking Sheet ID', description: 'Like the Booking sheet, for Mischief-brand deals only ("Mischief - CRM - Booking won"). Same service account / switch', envFallback: 'GOOGLE_OFFLINE_MISCHIEF_BOOKING_SHEET_ID' },
  { key: 'googleOfflineOtiumStagesSheetId', label: 'Offline Conversions — Otium Stages Sheet ID', description: 'Like the Stages sheet, for Otium-brand deals only (AC / INV PC + OT, Order IDs otium-…). Same service account / switch', envFallback: 'GOOGLE_OFFLINE_OTIUM_STAGES_SHEET_ID' },
  { key: 'googleOfflineOtiumBookingSheetId', label: 'Offline Conversions — Otium Booking Sheet ID', description: 'Like the Booking sheet, for Otium-brand deals only ("Otium - CRM - Booking won"). Same service account / switch', envFallback: 'GOOGLE_OFFLINE_OTIUM_BOOKING_SHEET_ID' },
  { key: 'googleOfflineSiloinaStagesSheetId', label: 'Offline Conversions — Siloina Stages Sheet ID', description: 'Like the Stages sheet, for Siloina-brand deals only (AC / INV, Order IDs siloina-…). Set it on the Siloina tenant. Same service account / switch', envFallback: 'GOOGLE_OFFLINE_SILOINA_STAGES_SHEET_ID' },
  { key: 'googleOfflineSiloinaBookingSheetId', label: 'Offline Conversions — Siloina Booking Sheet ID', description: 'Like the Booking sheet, for Siloina-brand deals only ("Siloina - CRM - Booking won"). Set it on the Siloina tenant. Same service account / switch', envFallback: 'GOOGLE_OFFLINE_SILOINA_BOOKING_SHEET_ID' },
  { key: 'whatsappSamaraPhoneNumberId', label: 'WhatsApp Phone Number ID — Samara', description: "Meta phone number ID for the Samara brand's WhatsApp Business number", envFallback: 'WHATSAPP_SAMARA_PHONE_NUMBER_ID' },
  { key: 'whatsappSamaraApiToken', label: 'WhatsApp API Token — Samara', description: 'System User (permanent) or temporary access token for the Samara number', envFallback: 'WHATSAPP_SAMARA_API_TOKEN' },
  { key: 'whatsappMischiefPhoneNumberId', label: 'WhatsApp Phone Number ID — Mischief', description: "Meta phone number ID for the Mischief brand's WhatsApp Business number", envFallback: 'WHATSAPP_MISCHIEF_PHONE_NUMBER_ID' },
  { key: 'whatsappMischiefApiToken', label: 'WhatsApp API Token — Mischief', description: 'System User (permanent) or temporary access token for the Mischief number', envFallback: 'WHATSAPP_MISCHIEF_API_TOKEN' },
  { key: 'whatsappOtiumPhoneNumberId', label: 'WhatsApp Phone Number ID — Otium', description: "Meta phone number ID for the Otium brand's WhatsApp Business number", envFallback: 'WHATSAPP_OTIUM_PHONE_NUMBER_ID' },
  { key: 'whatsappOtiumApiToken', label: 'WhatsApp API Token — Otium', description: 'System User (permanent) or temporary access token for the Otium number', envFallback: 'WHATSAPP_OTIUM_API_TOKEN' },
  { key: 'whatsappSamaraWabaId', label: 'WhatsApp Business Account ID — Samara', description: 'WABA ID that owns the Samara number — lets Chat > WhatsApp Templates sync approved templates from Meta (token needs whatsapp_business_management)', envFallback: 'WHATSAPP_SAMARA_WABA_ID' },
  { key: 'whatsappSamaraReceiveOnlyPhoneNumberIds', label: 'WhatsApp Receive-only Phone Number IDs — Samara', description: "Comma-separated phone number IDs of other Samara numbers (e.g. the old one) whose incoming chats should still land in Samara's inbox. The ERP never sends from them — replies go out from the main Samara number, and Meta's 24h window doesn't carry over, so such a customer needs a Message Template first", envFallback: 'WHATSAPP_SAMARA_RECEIVE_ONLY_PHONE_NUMBER_IDS' },
  { key: 'whatsappMischiefWabaId', label: 'WhatsApp Business Account ID — Mischief', description: 'WABA ID that owns the Mischief number — lets Chat > WhatsApp Templates sync approved templates from Meta (token needs whatsapp_business_management)', envFallback: 'WHATSAPP_MISCHIEF_WABA_ID' },
  { key: 'whatsappOtiumWabaId', label: 'WhatsApp Business Account ID — Otium', description: 'WABA ID that owns the Otium number — lets Chat > WhatsApp Templates sync approved templates from Meta (token needs whatsapp_business_management)', envFallback: 'WHATSAPP_OTIUM_WABA_ID' },
  { key: 'whatsappSiloinaPhoneNumberId', label: 'WhatsApp Phone Number ID — Siloina', description: "Meta phone number ID for the Siloina brand's WhatsApp Business number", envFallback: 'WHATSAPP_SILOINA_PHONE_NUMBER_ID' },
  { key: 'whatsappSiloinaApiToken', label: 'WhatsApp API Token — Siloina', description: 'System User (permanent) or temporary access token for the Siloina number', envFallback: 'WHATSAPP_SILOINA_API_TOKEN' },
  { key: 'whatsappSiloinaWabaId', label: 'WhatsApp Business Account ID — Siloina', description: 'WABA ID that owns the Siloina number — lets Chat > WhatsApp Templates sync approved templates from Meta (token needs whatsapp_business_management)', envFallback: 'WHATSAPP_SILOINA_WABA_ID' },
  { key: 'whatsappWebhookSecret', label: 'WhatsApp Webhook Verify Token', description: 'Value you choose and also enter in the Meta webhook subscription setup — shared across all 3 numbers if they sit under the same Meta App', envFallback: 'WHATSAPP_WEBHOOK_SECRET' },
  { key: 'whatsappAppSecret', label: 'WhatsApp Meta App Secret', description: 'Verifies inbound Cloud API webhook signatures (X-Hub-Signature-256) — shared across all 3 numbers if they sit under the same Meta App', envFallback: 'WHATSAPP_APP_SECRET' },
  { key: 'whatsappMischiefWebhookSecret', label: 'WhatsApp Webhook Verify Token — Mischief', description: 'Only if the Mischief number is in its own Meta App — verify token for /api/webhooks/whatsapp/mischief (empty = uses the shared verify token)', envFallback: 'WHATSAPP_MISCHIEF_WEBHOOK_SECRET' },
  { key: 'whatsappMischiefAppSecret', label: 'WhatsApp Meta App Secret — Mischief', description: 'Only if the Mischief number is in its own Meta App — verifies signatures on /api/webhooks/whatsapp/mischief (empty = uses the shared app secret)', envFallback: 'WHATSAPP_MISCHIEF_APP_SECRET' },
  { key: 'whatsappOtiumWebhookSecret', label: 'WhatsApp Webhook Verify Token — Otium', description: 'Only if the Otium number is in its own Meta App — verify token for /api/webhooks/whatsapp/otium (empty = uses the shared verify token)', envFallback: 'WHATSAPP_OTIUM_WEBHOOK_SECRET' },
  { key: 'whatsappOtiumAppSecret', label: 'WhatsApp Meta App Secret — Otium', description: 'Only if the Otium number is in its own Meta App — verifies signatures on /api/webhooks/whatsapp/otium (empty = uses the shared app secret)', envFallback: 'WHATSAPP_OTIUM_APP_SECRET' },
  { key: 'emailInboxWebhookSecret', label: 'Email Inbox Webhook Secret', description: 'Signing secret (whsec_…) of the Resend webhook subscribed to email.received — verifies inbound emails', envFallback: 'EMAIL_INBOX_WEBHOOK_SECRET' },
  { key: 'emailInboxFromAddress', label: 'Email Inbox From Address', description: 'Sender address for replies (uses the existing Resend API Key to send)', envFallback: 'EMAIL_INBOX_FROM_ADDRESS' },
  { key: 'emailInboxReplyToAddress', label: 'Email Inbox Reply-To Address', description: 'Address on a Resend receiving domain (e.g. inbox@reply.example.com) — set as Reply-To so guest replies land back in Chat › Email', envFallback: 'EMAIL_INBOX_REPLY_TO_ADDRESS' },
  { key: 'emailSmtpHost', label: 'Email SMTP Host (sales mailboxes)', description: 'SMTP server for reps who connect their own mailbox in Chat › Email (Zoho Mail organisation accounts: smtppro.zoho.com; EU/IN data centre: smtppro.zoho.eu / smtppro.zoho.in). Empty = smtppro.zoho.com', envFallback: 'EMAIL_SMTP_HOST' },
  { key: 'metaAdsAccessToken', label: 'Meta Ads Access Token (ads_read)', description: 'System User token from Business Manager with ads_read on the ad accounts below — pulls ad / video stats (plays, ThruPlays, watch time, spend) into Marketing › Campaigns. Read-only, never changes ads', envFallback: 'META_ADS_ACCESS_TOKEN' },
  { key: 'metaAdsSamaraAccountIds', label: 'Meta Ad Account IDs — Samara', description: 'Comma-separated ad account IDs (act_123… or just the number) whose campaigns are Samara\'s', envFallback: 'META_ADS_SAMARA_ACCOUNT_IDS' },
  { key: 'metaAdsMischiefAccountIds', label: 'Meta Ad Account IDs — Mischief', description: 'Comma-separated ad account IDs whose campaigns are Mischief\'s (may repeat an account shared with another brand)', envFallback: 'META_ADS_MISCHIEF_ACCOUNT_IDS' },
  { key: 'metaAdsOtiumAccountIds', label: 'Meta Ad Account IDs — Otium', description: 'Comma-separated ad account IDs whose campaigns are Otium\'s', envFallback: 'META_ADS_OTIUM_ACCOUNT_IDS' },
  { key: 'metaAdsSiloinaAccountIds', label: 'Meta Ad Account IDs — Siloina', description: 'Comma-separated ad account IDs whose campaigns are Siloina\'s — set it on the Siloina tenant', envFallback: 'META_ADS_SILOINA_ACCOUNT_IDS' },
  { key: 'googleAdsDeveloperToken', label: 'Google Ads Developer Token', description: 'From the manager (MCC) account › Tools › API Center. Needs Basic access or higher: a Test-access token only reads test accounts. Pulls campaign / ad stats into Marketing › Google Ads. Read-only, never changes ads', envFallback: 'GOOGLE_ADS_DEVELOPER_TOKEN' },
  { key: 'googleAdsClientId', label: 'Google Ads OAuth Client ID', description: 'OAuth client (Google Cloud › Credentials) the refresh token below was made with', envFallback: 'GOOGLE_ADS_CLIENT_ID' },
  { key: 'googleAdsClientSecret', label: 'Google Ads OAuth Client Secret', description: 'Secret of the OAuth client above', envFallback: 'GOOGLE_ADS_CLIENT_SECRET' },
  { key: 'googleAdsRefreshToken', label: 'Google Ads Refresh Token', description: 'OAuth refresh token (scope adwords) of a Google user with access to the accounts below', envFallback: 'GOOGLE_ADS_REFRESH_TOKEN' },
  { key: 'googleAdsLoginCustomerId', label: 'Google Ads Login Customer ID (MCC)', description: 'The manager account the accounts below are reached through, e.g. 123-456-7890. Empty when the user has direct access to each account', envFallback: 'GOOGLE_ADS_LOGIN_CUSTOMER_ID' },
  { key: 'googleAdsSamaraCustomerIds', label: 'Google Ads Customer IDs — Samara', description: 'Comma-separated Google Ads account IDs (123-456-7890 or 1234567890) whose campaigns are Samara\'s. Ad accounts only, not the manager account', envFallback: 'GOOGLE_ADS_SAMARA_CUSTOMER_IDS' },
  { key: 'googleAdsMischiefCustomerIds', label: 'Google Ads Customer IDs — Mischief', description: 'Comma-separated Google Ads account IDs whose campaigns are Mischief\'s (may repeat an account shared with another brand)', envFallback: 'GOOGLE_ADS_MISCHIEF_CUSTOMER_IDS' },
  { key: 'googleAdsOtiumCustomerIds', label: 'Google Ads Customer IDs — Otium', description: 'Comma-separated Google Ads account IDs whose campaigns are Otium\'s', envFallback: 'GOOGLE_ADS_OTIUM_CUSTOMER_IDS' },
  { key: 'googleAdsSiloinaCustomerIds', label: 'Google Ads Customer IDs — Siloina', description: 'Comma-separated Google Ads account IDs whose campaigns are Siloina\'s — set it on the Siloina tenant', envFallback: 'GOOGLE_ADS_SILOINA_CUSTOMER_IDS' },
  { key: 'flywireApiKey', label: 'Flywire API Key', description: 'Sent as X-Authentication-Key on every Flywire API call (Finance › Flywire Links). Sandbox and live keys differ — must match Flywire Environment', envFallback: 'FLYWIRE_API_KEY' },
  { key: 'flywireSharedSecret', label: 'Flywire Shared Secret', description: 'Verifies the X-Flywire-Digest signature on payment callbacks (/api/webhooks/flywire?tenant=<slug>). Empty = every callback rejected', envFallback: 'FLYWIRE_SHARED_SECRET' },
  { key: 'flywireRecipientId', label: 'Flywire Recipient ID (portal code)', description: 'Portal code payment links are created for, e.g. D0398 (demo). Its booking_reference field carries the ERP reference', envFallback: 'FLYWIRE_RECIPIENT_ID' },
  { key: 'flywireEnvironment', label: 'Flywire Environment', description: '"sandbox" (api-platform-sandbox.flywire.com, test cards only) or "production" (real money). Empty = sandbox', envFallback: 'FLYWIRE_ENVIRONMENT' },
  { key: 'metaLeadsWebhookSecret', label: 'Meta Lead Ads Webhook Secret', description: 'Verify token for the Meta leadgen webhook subscription, and the header secret for flat payloads (Zapier/Make: X-Webhook-Secret or Authorization: Bearer)', envFallback: 'META_LEADS_WEBHOOK_SECRET' },
  { key: 'metaLeadsPageToken', label: 'Meta Lead Ads Page Access Token', description: 'Page token with leads_retrieval — used to fetch the lead details Meta only references by leadgen_id', envFallback: 'META_LEADS_PAGE_TOKEN' },
  { key: 'metaLeadsAppSecret', label: 'Meta Lead Ads App Secret', description: 'Verifies leadgen webhook signatures (X-Hub-Signature-256) — same as the WhatsApp App Secret if both live in one Meta App', envFallback: 'META_LEADS_APP_SECRET' },
  { key: 'metaDmVerifyToken', label: 'Meta DM Webhook Verify Token', description: 'Shared / Samara Meta App — value you choose and also enter as the Verify Token for /api/webhooks/meta-messaging (Messenger + Instagram) in the Meta App', envFallback: 'META_DM_VERIFY_TOKEN' },
  { key: 'metaDmAppSecret', label: 'Meta DM App Secret', description: 'Shared / Samara Meta App — App Secret of the Meta App delivering Messenger/Instagram DMs — verifies webhook signatures (X-Hub-Signature-256)', envFallback: 'META_DM_APP_SECRET' },
  { key: 'metaDmAppId', label: 'Meta App ID', description: 'Shared / Samara Meta App — the App ID (App settings → Basic). Used by Connect via Facebook together with the Meta DM App Secret', envFallback: 'META_DM_APP_ID' },
  { key: 'metaDmLoginConfigId', label: 'Facebook Login for Business Configuration ID', description: 'Facebook Login for Business → Configurations → the config with pages_messaging + instagram_manage_messages (the config_id in its login URL). Enables Connect via Facebook', envFallback: 'META_DM_LOGIN_CONFIG_ID' },
  { key: 'metaDmSamaraPageId', label: 'Facebook Page ID — Samara', description: "Samara's Facebook Page id — routes Messenger DMs to this brand, and is the Page replies (Messenger and Instagram) are sent from", envFallback: 'META_DM_SAMARA_PAGE_ID' },
  { key: 'metaDmSamaraIgAccountId', label: 'Instagram Account ID — Samara', description: "Samara's Instagram professional account id (the one linked to the Page above) — routes Instagram DMs to this brand", envFallback: 'META_DM_SAMARA_IG_ACCOUNT_ID' },
  { key: 'metaDmSamaraPageToken', label: 'Page Access Token — Samara', description: 'Long-lived Page token with pages_messaging + instagram_manage_messages — used to send replies and fetch sender names', envFallback: 'META_DM_SAMARA_PAGE_TOKEN' },
  { key: 'metaDmSamaraPageName', label: 'Facebook Page Name — Samara', description: 'Set by Connect via Facebook', envFallback: 'META_DM_SAMARA_PAGE_NAME', managed: true },
  { key: 'metaDmMischiefPageId', label: 'Facebook Page ID — Mischief', description: "Mischief's Facebook Page id — routes Messenger DMs to this brand, and is the Page replies (Messenger and Instagram) are sent from", envFallback: 'META_DM_MISCHIEF_PAGE_ID' },
  { key: 'metaDmMischiefIgAccountId', label: 'Instagram Account ID — Mischief', description: "Mischief's Instagram professional account id (the one linked to the Page above) — routes Instagram DMs to this brand", envFallback: 'META_DM_MISCHIEF_IG_ACCOUNT_ID' },
  { key: 'metaDmMischiefPageToken', label: 'Page Access Token — Mischief', description: 'Long-lived Page token with pages_messaging + instagram_manage_messages — used to send replies and fetch sender names', envFallback: 'META_DM_MISCHIEF_PAGE_TOKEN' },
  { key: 'metaDmMischiefPageName', label: 'Facebook Page Name — Mischief', description: 'Set by Connect via Facebook', envFallback: 'META_DM_MISCHIEF_PAGE_NAME', managed: true },
  { key: 'metaDmMischiefVerifyToken', label: 'Meta DM Webhook Verify Token — Mischief', description: 'Only if Mischief\'s Page/Instagram sits in its own Meta App — the Verify Token entered in that app (empty = uses the shared one)', envFallback: 'META_DM_MISCHIEF_VERIFY_TOKEN' },
  { key: 'metaDmMischiefAppSecret', label: 'Meta DM App Secret — Mischief', description: 'Only if Mischief\'s Page/Instagram sits in its own Meta App — that app\'s App Secret, to verify its webhook signatures (empty = uses the shared one)', envFallback: 'META_DM_MISCHIEF_APP_SECRET' },
  { key: 'metaDmOtiumPageId', label: 'Facebook Page ID — Otium', description: "Otium's Facebook Page id — routes Messenger DMs to this brand, and is the Page replies (Messenger and Instagram) are sent from", envFallback: 'META_DM_OTIUM_PAGE_ID' },
  { key: 'metaDmOtiumIgAccountId', label: 'Instagram Account ID — Otium', description: "Otium's Instagram professional account id (the one linked to the Page above) — routes Instagram DMs to this brand", envFallback: 'META_DM_OTIUM_IG_ACCOUNT_ID' },
  { key: 'metaDmOtiumPageToken', label: 'Page Access Token — Otium', description: 'Long-lived Page token with pages_messaging + instagram_manage_messages — used to send replies and fetch sender names', envFallback: 'META_DM_OTIUM_PAGE_TOKEN' },
  { key: 'metaDmOtiumPageName', label: 'Facebook Page Name — Otium', description: 'Set by Connect via Facebook', envFallback: 'META_DM_OTIUM_PAGE_NAME', managed: true },
  { key: 'metaDmSiloinaPageId', label: 'Facebook Page ID — Siloina', description: "Siloina's Facebook Page id — routes Messenger DMs to this brand, and is the Page replies (Messenger and Instagram) are sent from", envFallback: 'META_DM_SILOINA_PAGE_ID' },
  { key: 'metaDmSiloinaIgAccountId', label: 'Instagram Account ID — Siloina', description: "Siloina's Instagram professional account id (the one linked to the Page above) — routes Instagram DMs to this brand", envFallback: 'META_DM_SILOINA_IG_ACCOUNT_ID' },
  { key: 'metaDmSiloinaPageToken', label: 'Page Access Token — Siloina', description: 'Long-lived Page token with pages_messaging + instagram_manage_messages — used to send replies and fetch sender names', envFallback: 'META_DM_SILOINA_PAGE_TOKEN' },
  { key: 'metaDmSiloinaPageName', label: 'Facebook Page Name — Siloina', description: 'Set by Connect via Facebook', envFallback: 'META_DM_SILOINA_PAGE_NAME', managed: true },
  { key: 'metaDmOtiumVerifyToken', label: 'Meta DM Webhook Verify Token — Otium', description: 'Only if Otium\'s Page/Instagram sits in its own Meta App — the Verify Token entered in that app (empty = uses the shared one)', envFallback: 'META_DM_OTIUM_VERIFY_TOKEN' },
  { key: 'metaDmOtiumAppSecret', label: 'Meta DM App Secret — Otium', description: 'Only if Otium\'s Page/Instagram sits in its own Meta App — that app\'s App Secret, to verify its webhook signatures (empty = uses the shared one)', envFallback: 'META_DM_OTIUM_APP_SECRET' },
  { key: 'igLoginAppId', label: 'Instagram App ID', description: 'Shared / Samara Meta App — Instagram → API setup with Instagram login → "Instagram app ID" (not the Meta App ID). Used by Connect Instagram below', envFallback: 'IG_LOGIN_APP_ID' },
  { key: 'igLoginAppSecret', label: 'Instagram App Secret', description: 'Shared / Samara Meta App — the matching "Instagram app secret". Exchanges the login code for a token, and verifies Instagram webhook signatures', envFallback: 'IG_LOGIN_APP_SECRET' },
  { key: 'igLoginMischiefAppId', label: 'Instagram App ID — Mischief', description: "Only if Mischief's Instagram sits in its own Meta App — that app's Instagram app ID (empty = uses the shared one)", envFallback: 'IG_LOGIN_MISCHIEF_APP_ID' },
  { key: 'igLoginMischiefAppSecret', label: 'Instagram App Secret — Mischief', description: "Only if Mischief's Instagram sits in its own Meta App — that app's Instagram app secret (empty = uses the shared one)", envFallback: 'IG_LOGIN_MISCHIEF_APP_SECRET' },
  { key: 'igLoginOtiumAppId', label: 'Instagram App ID — Otium', description: "Only if Otium's Instagram sits in its own Meta App — that app's Instagram app ID (empty = uses the shared one)", envFallback: 'IG_LOGIN_OTIUM_APP_ID' },
  { key: 'igLoginOtiumAppSecret', label: 'Instagram App Secret — Otium', description: "Only if Otium's Instagram sits in its own Meta App — that app's Instagram app secret (empty = uses the shared one)", envFallback: 'IG_LOGIN_OTIUM_APP_SECRET' },
  { key: 'igLoginSamaraToken', label: 'Instagram Login Token — Samara', description: 'Set by Connect Instagram — long-lived Instagram user token, auto-refreshed', envFallback: 'IG_LOGIN_SAMARA_TOKEN', managed: true },
  { key: 'igLoginSamaraTokenExpiresAt', label: 'Instagram Login Token Expiry — Samara', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_SAMARA_TOKEN_EXPIRES_AT', managed: true },
  { key: 'igLoginSamaraUsername', label: 'Instagram Login Username — Samara', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_SAMARA_USERNAME', managed: true },
  { key: 'igLoginMischiefToken', label: 'Instagram Login Token — Mischief', description: 'Set by Connect Instagram — long-lived Instagram user token, auto-refreshed', envFallback: 'IG_LOGIN_MISCHIEF_TOKEN', managed: true },
  { key: 'igLoginMischiefTokenExpiresAt', label: 'Instagram Login Token Expiry — Mischief', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_MISCHIEF_TOKEN_EXPIRES_AT', managed: true },
  { key: 'igLoginMischiefUsername', label: 'Instagram Login Username — Mischief', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_MISCHIEF_USERNAME', managed: true },
  { key: 'igLoginOtiumToken', label: 'Instagram Login Token — Otium', description: 'Set by Connect Instagram — long-lived Instagram user token, auto-refreshed', envFallback: 'IG_LOGIN_OTIUM_TOKEN', managed: true },
  { key: 'igLoginOtiumTokenExpiresAt', label: 'Instagram Login Token Expiry — Otium', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_OTIUM_TOKEN_EXPIRES_AT', managed: true },
  { key: 'igLoginOtiumUsername', label: 'Instagram Login Username — Otium', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_OTIUM_USERNAME', managed: true },
  { key: 'igLoginSiloinaToken', label: 'Instagram Login Token — Siloina', description: 'Set by Connect Instagram — long-lived Instagram user token, auto-refreshed', envFallback: 'IG_LOGIN_SILOINA_TOKEN', managed: true },
  { key: 'igLoginSiloinaTokenExpiresAt', label: 'Instagram Login Token Expiry — Siloina', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_SILOINA_TOKEN_EXPIRES_AT', managed: true },
  { key: 'igLoginSiloinaUsername', label: 'Instagram Login Username — Siloina', description: 'Set by Connect Instagram', envFallback: 'IG_LOGIN_SILOINA_USERNAME', managed: true },
]

export const VALID_TENANT_SECRET_KEYS = new Set<string>(TENANT_SECRET_DEFINITIONS.map(s => s.key))
export const TENANT_SECRET_ENV_FALLBACK: Record<TenantSecretKey, string> = Object.fromEntries(
  TENANT_SECRET_DEFINITIONS.map(s => [s.key, s.envFallback]),
) as Record<TenantSecretKey, string>

// How Super Admin → Secrets groups the list, so each brand's WhatsApp credentials sit
// together. Order here = display order; within a group, definitions keep their list order
// except WhatsApp, which follows WHATSAPP_FIELD_ORDER. The shared WhatsApp verify token /
// app secret belong to the shared endpoint, which is the Samara number's Meta App.
export const TENANT_SECRET_GROUPS: { id: string; label: string; match: (key: TenantSecretKey) => boolean }[] = [
  { id: 'wa-samara', label: 'WhatsApp — Samara', match: k => k.startsWith('whatsappSamara') || k === 'whatsappWebhookSecret' || k === 'whatsappAppSecret' },
  { id: 'wa-mischief', label: 'WhatsApp — Mischief', match: k => k.startsWith('whatsappMischief') },
  { id: 'wa-otium', label: 'WhatsApp — Otium', match: k => k.startsWith('whatsappOtium') },
  { id: 'wa-siloina', label: 'WhatsApp — Siloina', match: k => k.startsWith('whatsappSiloina') },
  { id: 'email', label: 'Email (Resend)', match: k => k.startsWith('resend') || k.startsWith('emailInbox') || k.startsWith('emailSmtp') },
  { id: 'meta-dm', label: 'Facebook & Instagram DM', match: k => k.startsWith('metaDm') },
  { id: 'ig-login', label: 'Instagram Login (DM)', match: k => k.startsWith('igLogin') },
  { id: 'meta-leads', label: 'Meta Lead Ads', match: k => k.startsWith('metaLeads') },
  { id: 'meta-ads', label: 'Meta Ads (stats)', match: k => k.startsWith('metaAds') },
  { id: 'google-ads', label: 'Google Ads (stats)', match: k => k.startsWith('googleAds') && k !== 'googleAdsConversionsSheetId' },
  { id: 'freshsales', label: 'Freshsales', match: k => k.startsWith('freshsales') },
  { id: 'flywire', label: 'Flywire (payment links)', match: k => k.startsWith('flywire') },
  { id: 'other', label: 'Other', match: () => true },
]

const WHATSAPP_FIELD_ORDER = ['PhoneNumberId', 'ApiToken', 'WabaId', 'ReceiveOnlyPhoneNumberIds', 'WebhookSecret', 'AppSecret']
const whatsappFieldRank = (key: string) => {
  const i = WHATSAPP_FIELD_ORDER.findIndex(f => key.endsWith(f))
  return i === -1 ? WHATSAPP_FIELD_ORDER.length : i
}

/** TENANT_SECRET_DEFINITIONS bucketed by TENANT_SECRET_GROUPS (each key lands in its first matching group). */
export function groupedTenantSecretDefinitions() {
  const buckets = TENANT_SECRET_GROUPS.map(g => ({ id: g.id, label: g.label, items: [] as typeof TENANT_SECRET_DEFINITIONS }))
  for (const def of TENANT_SECRET_DEFINITIONS) {
    if (def.managed) continue
    const idx = TENANT_SECRET_GROUPS.findIndex(g => g.match(def.key))
    buckets[idx].items.push(def)
  }
  for (const b of buckets) {
    if (b.id.startsWith('wa-')) b.items.sort((a, z) => whatsappFieldRank(a.key) - whatsappFieldRank(z.key))
  }
  return buckets.filter(b => b.items.length > 0)
}

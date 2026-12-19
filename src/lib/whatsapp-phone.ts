/**
 * Validates a number typed (or prefilled from a lead) to start a new WhatsApp chat, and
 * turns it into the bare international digits Meta expects ("12502584306").
 *
 * Why this is strict: website-form leads often carry a number without its country code
 * ("2502584306" from a Canadian guest). Sent as-is, Meta reads the first digits as a
 * country code (+250 = Rwanda) and the template fails with #131026 "Message undeliverable".
 * So a number must say its country explicitly:
 *   - "+…" or "00…"  → international, taken as written
 *   - "0…"           → Indonesian local, becomes 62…
 *   - "62…" (bare)   → Indonesian with country code but no + (the form's long-standing habit)
 *   - any other bare digits → rejected: ask for "+" and the country code
 * Then the length is checked, per country for the markets we see most often.
 *
 * Client-safe (no server imports): used by NewChatForm and POST /api/whatsapp/conversations.
 */

// `fromLocalZero`: the number was typed/stored in local "0…" form and was read as Indonesian.
// A foreign local number ("0417 771 106" from an Australian) would be wrong, so the form says so.
export type WhatsappPhoneCheck = { ok: true; phone: string; fromLocalZero: boolean } | { ok: false; error: string }

// Country code → allowed national-number lengths (digits after the country code).
// Only countries we can state confidently; others get the generic E.164 length check.
const NATIONAL_LENGTHS: Record<string, number[]> = {
  '1': [10],          // US / Canada (NANP)
  '7': [10],          // Russia / Kazakhstan
  '27': [9],          // South Africa
  '30': [10],         // Greece
  '31': [9],          // Netherlands
  '33': [9],          // France
  '34': [9],          // Spain
  '39': [9, 10],      // Italy
  '40': [9],          // Romania
  '41': [9],          // Switzerland
  '44': [10],         // United Kingdom
  '45': [8],          // Denmark
  '47': [8],          // Norway
  '52': [10],         // Mexico
  '55': [10, 11],     // Brazil
  '61': [9],          // Australia
  '62': [9, 10, 11, 12], // Indonesia
  '64': [8, 9, 10],   // New Zealand
  '65': [8],          // Singapore
  '60': [9, 10],      // Malaysia
  '63': [10],         // Philippines
  '66': [9],          // Thailand
  '81': [10],         // Japan (mobile)
  '82': [9, 10],      // South Korea
  '86': [11],         // China (mobile)
  '84': [9, 10],      // Vietnam
  '90': [10],         // Turkey
  '91': [10],         // India
  '250': [9],         // Rwanda
  '351': [9],         // Portugal
  '353': [9],         // Ireland
  '852': [8],         // Hong Kong
  '966': [9],         // Saudi Arabia
  '971': [9],         // UAE
  '972': [9],         // Israel
}

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g

export function checkWhatsappPhone(raw: string | null | undefined): WhatsappPhoneCheck {
  const s = (raw ?? '').replace(INVISIBLE, '').trim()
  if (!s) return { ok: false, error: 'Phone number is required.' }

  let digits: string
  let fromLocalZero = false
  if (s.startsWith('+')) digits = s.slice(1).replace(/\D/g, '')
  else {
    const bare = s.replace(/\D/g, '')
    if (bare.startsWith('00')) digits = bare.slice(2)
    else if (bare.startsWith('0')) { digits = `62${bare.slice(1)}`; fromLocalZero = true }
    else if (bare.startsWith('62')) digits = bare
    else return { ok: false, error: 'Add "+" and the country code, e.g. +1 250 258 4306 or +61 412 345 678.' }
  }

  if (!/^[1-9]\d{7,14}$/.test(digits)) return { ok: false, error: 'This number is too short or too long. Check it and include the country code.' }

  for (const len of [3, 2, 1]) {
    const cc = digits.slice(0, len)
    const allowed = NATIONAL_LENGTHS[cc]
    if (!allowed) continue
    const national = digits.length - len
    if (!allowed.includes(national)) {
      return { ok: false, error: `A +${cc} number needs ${allowed.join(' or ')} digits after the country code; this one has ${national}. Check the country code.` }
    }
    break
  }
  return { ok: true, phone: digits, fromLocalZero }
}

// For a chat that already exists: its stored number is bare digits ("17192149500"), so it's read
// as international ("+" in front) and checked the same way. Catches chats opened before the
// check above existed with the country code missing ("7192149500" → read as +7 with 9 digits),
// which Meta would otherwise refuse every time with #131026.
export function checkStoredWhatsappPhone(stored: string): WhatsappPhoneCheck {
  const digits = stored.replace(INVISIBLE, '').replace(/\D/g, '')
  const check = checkWhatsappPhone(`+${digits}`)
  if (check.ok) return check
  return { ok: false, error: `This chat's number (${stored}) is missing its country code or is wrong, so WhatsApp can't deliver to it. ${check.error} Start a new chat with the full number, including "+" and the country code.` }
}

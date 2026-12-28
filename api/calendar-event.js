import crypto from 'node:crypto';

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// Convierte cualquier id de cuenta a un eventId válido para Google Calendar (base32hex: [a-v0-9])
function toCalendarEventId(recordId) {
  const digest = crypto.createHash('sha256').update(String(recordId)).digest();
  const alphabet = '0123456789abcdefghijklmnopqrstuv';
  let out = 'acct';
  for (let i = 0; i < 24; i++) {
    out += alphabet[digest[i] % 32];
  }
  return out;
}

function normalizePrivateKey(rawKey) {
  return String(rawKey || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n');
}

async function getServiceAccountToken(email, rawKey) {
  const privateKey = normalizePrivateKey(rawKey);
  const now = Math.floor(Date.now() / 1000);

  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: email,
      scope: 'https://www.googleapis.com/auth/calendar.events',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    })
  );

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const signature = signer.sign(privateKey, 'base64url');
  const assertion = `${unsigned}.${signature}`;

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(`JWT token error: ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const {
      GOOGLE_SERVICE_ACCOUNT_EMAIL,
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY,
      GOOGLE_CALENDAR_ID,
      CALENDAR_TIMEZONE = 'America/Caracas'
    } = process.env;

    if (!GOOGLE_SERVICE_ACCOUNT_EMAIL || !GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || !GOOGLE_CALENDAR_ID) {
      return res.status(500).json({ error: 'Missing Google Service Account env vars' });
    }

    const record = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (!record.id) {
      return res.status(400).json({ error: 'Missing record id' });
    }

    const accessToken = await getServiceAccountToken(
      GOOGLE_SERVICE_ACCOUNT_EMAIL,
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY
    );

    const calBaseUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR_ID)}/events`;
    const eventId = toCalendarEventId(record.id);
    const eventUrl = `${calBaseUrl}/${encodeURIComponent(eventId)}`;

    if (req.method === 'DELETE' || record.action === 'delete') {
      const delResp = await fetch(eventUrl, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (delResp.status === 404 || delResp.status === 410) {
        return res.status(200).json({ ok: true, eventId, deleted: false, reason: 'not_found' });
      }
      if (!delResp.ok) {
        const delData = await delResp.json().catch(() => ({}));
        return res.status(502).json({ error: 'Google Calendar delete error', details: delData });
      }
      return res.status(200).json({ ok: true, eventId, deleted: true });
    }

    if (!record.remindDate || !record.accountName || !record.clientName) {
      return res.status(400).json({ error: 'Invalid record payload' });
    }

    const eventPayload = {
      summary: `Avisar a ${record.clientName} - Vence ${record.accountName}`,
      description:
        `Recordatorio (${record.remindDays ?? 2} días antes): ${record.accountName} de ${record.clientName}.\n` +
        `Compra: ${record.purchaseDate || '-'}\n` +
        `Vence: ${record.expiryDate || '-'}\n` +
        (record.price ? `Monto: ${record.price}\n` : '') +
        (record.waUrl ? `WhatsApp: ${record.waUrl}` : ''),
      start: { dateTime: `${record.remindDate}T09:00:00`, timeZone: CALENDAR_TIMEZONE },
      end: { dateTime: `${record.remindDate}T09:15:00`, timeZone: CALENDAR_TIMEZONE },
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 0 }]
      }
    };

    // 1) Intentar actualizar el evento existente de esa cuenta
    let calResp = await fetch(eventUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(eventPayload)
    });

    // 2) Si aún no existe, crearlo con id determinista
    if (calResp.status === 404) {
      calResp = await fetch(calBaseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ id: eventId, ...eventPayload })
      });
    }

    const calData = await calResp.json();
    if (!calResp.ok) {
      return res.status(502).json({ error: 'Google Calendar API error', details: calData });
    }

    return res.status(200).json({ ok: true, eventId: calData.id });
  } catch (err) {
    return res.status(500).json({ error: 'Unexpected error', message: err.message });
  }
}
function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildOtpEmailHtml(params: {
  role: 'admin' | 'student';
  recipientName: string;
  otpCode: string;
}): string {
  const title =
    params.role === 'admin'
      ? 'Administrator Password Reset Verification'
      : 'Candidate Account Recovery Verification';

  return `
  <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
    <div style="background: #0f172a; color: #ffffff; padding: 20px 24px;">
      <h2 style="margin: 0; font-size: 18px;">BEGUSARAI DIGITAL CENTER • Pariksha CBT</h2>
      <p style="margin: 4px 0 0; font-size: 12px; color: #94a3b8;">${title}</p>
    </div>
    <div style="padding: 24px; color: #1e293b;">
      <p style="margin-top: 0; font-size: 14px;">Dear <strong>${params.recipientName}</strong>,</p>
      <p style="font-size: 13px; line-height: 1.6; color: #475569;">
        Use the 6-digit verification code below to complete your request on the Pariksha CBT Examination Portal:
      </p>
      <div style="margin: 20px 0; padding: 16px; background: #eff6ff; border: 2px dashed #3b82f6; border-radius: 10px; text-align: center;">
        <span style="font-family: monospace; font-size: 28px; font-weight: 800; letter-spacing: 6px; color: #1d4ed8;">${params.otpCode}</span>
      </div>
      <p style="font-size: 12px; color: #64748b;">
        This code expires in 10 minutes. Do not share it with anyone.
      </p>
    </div>
  </div>`;
}

export async function sendGmail(params: {
  to: string;
  subject: string;
  htmlBody: string;
  token: string;
}): Promise<{ id: string }> {
  const encodedSubject = `=?utf-8?B?${btoa(unescape(encodeURIComponent(params.subject)))}?=`;
  const mimeMessage = [
    `To: ${params.to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    '',
    params.htmlBody,
  ].join('\r\n');

  const raw = encodeBase64UrlUtf8(mimeMessage);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gmail API error (${res.status}): ${errText}`);
  }

  return res.json();
}

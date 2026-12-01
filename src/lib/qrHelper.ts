import QRCode from 'qrcode';

export async function generateQrDataUrl(payload: Record<string, any> | string): Promise<string> {
  try {
    const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return await QRCode.toDataURL(content, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 220,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
  } catch (err) {
    console.error('QR generation failed:', err);
    return '';
  }
}

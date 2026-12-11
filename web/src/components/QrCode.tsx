import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface Props {
  /** The text/URL to encode. */
  value: string;
  /** Rendered size in px (default 140). */
  size?: number;
  /** Accessible label for the image. */
  title?: string;
}

/**
 * A small client-side QR code (renders a PNG data URL). Used to let phones
 * scan a link and join a session without typing the code.
 */
export function QrCode({ value, size = 140, title }: Props) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDataUrl(null);
    QRCode.toDataURL(value, { width: size, margin: 1 })
      .then((url) => {
        if (alive) setDataUrl(url);
      })
      .catch(() => {
        if (alive) setDataUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [value, size]);

  if (!dataUrl) return null;
  return (
    <img
      className="qr-code"
      src={dataUrl}
      alt={title ?? 'QR code'}
      width={size}
      height={size}
    />
  );
}

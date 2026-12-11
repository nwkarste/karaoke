// The session QR card: the code phones scan + the editable plain-HTTP join
// URL. Pure props, memoized so the per-frame App re-renders (pos/score) don't
// touch it.
import { memo } from 'react';
import { QrCode } from './QrCode';

interface Props {
  code: string;
  phoneBaseUrl: string;
  onUrlChange: (url: string) => void;
}

export const SessionQR = memo(function SessionQR({
  code,
  phoneBaseUrl,
  onUrlChange,
}: Props) {
  if (!phoneBaseUrl.trim()) return null;
  return (
    <div className="session-qr">
      <QrCode
        value={`${phoneBaseUrl.replace(/\/+$/, '')}/?code=${code}#/phone`}
        size={104}
        title="Scan to join from a phone"
      />
      <input
        className="session-qr-url"
        type="text"
        value={phoneBaseUrl}
        onChange={(e) => onUrlChange(e.target.value)}
        title="Phone join URL (plain HTTP — phones don't use the mic/cert)"
      />
    </div>
  );
});

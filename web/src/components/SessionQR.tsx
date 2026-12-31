// The session QR card: the code phones scan + the editable plain-HTTP join
// URL. Floating (fixed) so it stays out of the page flow; draggable by its
// header, resizable by its corner grip, and minimizable to just the header.
// Position/size/minimized persist in localStorage (karaoke.qrCard), so a
// card moved out of the way stays there across reloads.
import { memo, useEffect, useRef, useState } from 'react';
import { QrCode } from './QrCode';

interface Props {
  code: string;
  phoneBaseUrl: string;
  onUrlChange: (url: string) => void;
}

interface CardState {
  x: number;
  y: number;
  size: number; // QR edge in px
  minimized: boolean;
}

const MIN_SIZE = 48;
const MAX_SIZE = 256;
const CARD_PAD = 22; // padding (10+10) + border (1+1)

function loadCard(): CardState {
  try {
    const stored = localStorage.getItem('karaoke.qrCard');
    if (stored) {
      const p = JSON.parse(stored) as Partial<CardState>;
      if (typeof p.x === 'number' && typeof p.y === 'number') {
        return {
          x: Math.max(0, p.x),
          y: Math.max(0, p.y),
          size:
            typeof p.size === 'number'
              ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, p.size))
              : 104,
          minimized: p.minimized === true,
        };
      }
    }
  } catch {
    /* ignore */
  }
  // Default: top-right, like the original fixed placement.
  return {
    x: Math.max(0, window.innerWidth - 104 - CARD_PAD),
    y: 12,
    size: 104,
    minimized: false,
  };
}

export const SessionQR = memo(function SessionQR({
  code,
  phoneBaseUrl,
  onUrlChange,
}: Props) {
  const [card, setCard] = useState<CardState>(loadCard);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Active drag/resize gesture, anchored at the pointerdown point.
  const dragRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    startCard: CardState;
    width: number;
    height: number;
  } | null>(null);

  // Persist wherever the card ends up (drag, resize, minimize).
  useEffect(() => {
    try {
      localStorage.setItem('karaoke.qrCard', JSON.stringify(card));
    } catch {
      /* ignore */
    }
  }, [card]);

  const startDrag = (mode: 'move' | 'resize') => (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const el = cardRef.current;
    const rect = el?.getBoundingClientRect();
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startCard: card,
      width: rect?.width ?? card.size + CARD_PAD,
      height: rect?.height ?? card.size + CARD_PAD,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.mode === 'move') {
      setCard({
        ...drag.startCard,
        x: Math.min(
          Math.max(0, drag.startCard.x + dx),
          Math.max(0, window.innerWidth - drag.width),
        ),
        y: Math.min(
          Math.max(0, drag.startCard.y + dy),
          Math.max(0, window.innerHeight - drag.height),
        ),
      });
    } else {
      // Resize from the bottom-left corner (natural for a top-right card):
      // the right edge stays fixed, so growth extends leftward (drag left)
      // and downward (drag down). Shift up if growth would overflow the
      // bottom, and clamp x at 0 if the card is wider than the viewport.
      const size = Math.min(
        MAX_SIZE,
        Math.max(MIN_SIZE, drag.startCard.size + Math.max(-dx, dy)),
      );
      const rightEdge = drag.startCard.x + drag.startCard.size + CARD_PAD;
      setCard({
        ...drag.startCard,
        size,
        x: Math.max(0, rightEdge - size - CARD_PAD),
        y: Math.max(0, Math.min(drag.startCard.y, window.innerHeight - size - CARD_PAD)),
      });
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  if (!phoneBaseUrl.trim()) return null;
  return (
    <div
      ref={cardRef}
      className={`session-qr${card.minimized ? ' minimized' : ''}`}
      style={{ left: card.x, top: card.y }}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div
        className="session-qr-header"
        onPointerDown={startDrag('move')}
        title="Drag to move"
      >
        <span className="session-qr-title">📱 Scan to join</span>
        <button
          className="session-qr-toggle"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setCard({ ...card, minimized: !card.minimized })}
          aria-label={card.minimized ? 'Expand QR card' : 'Minimize QR card'}
          aria-expanded={!card.minimized}
        >
          {card.minimized ? '+' : '–'}
        </button>
      </div>
      {!card.minimized && (
        <>
          <QrCode
            value={`${phoneBaseUrl.replace(/\/+$/, '')}/?code=${code}#/phone`}
            size={card.size}
            title="Scan to join from a phone"
          />
          <input
            className="session-qr-url"
            type="text"
            style={{ width: card.size }}
            value={phoneBaseUrl}
            onChange={(e) => onUrlChange(e.target.value)}
            title="Phone join URL (plain HTTP — phones don't use the mic/cert)"
          />
          <div
            className="session-qr-resize"
            onPointerDown={startDrag('resize')}
            title="Drag to resize"
            aria-hidden="true"
          >
            ⤡
          </div>
        </>
      )}
    </div>
  );
});

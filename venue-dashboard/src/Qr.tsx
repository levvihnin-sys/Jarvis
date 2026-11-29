import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { venueStartLink } from '@ryadom/shared';
import { api, type AuthMethods } from './api';
import { Banner } from './ui';

/** QR для столиков: гость сканирует камерой — Telegram открывает «Рядом» сразу в зоне заведения. */
export function Qr({ venueId, venueName }: { venueId: string; venueName: string }) {
  const [methods, setMethods] = useState<AuthMethods | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void api.authMethods().then(setMethods);
  }, []);

  const link = methods?.botUsername ? venueStartLink(methods.botUsername, venueId) : null;
  const svg = useMemo(() => {
    if (!link) return null;
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    return qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
  }, [link]);

  if (!methods) return <div className="card">Загрузка…</div>;
  if (!link || !svg) {
    return <Banner kind="info">QR-коды доступны в Telegram-версии «Рядом».</Banner>;
  }

  const download = () => {
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ryadom-qr-${venueId}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* буфер недоступен */
    }
  };

  return (
    <div className="qr-page">
      <div className="card qr-card">
        <div className="qr-print">
          <p className="qr-title">Кто здесь? 👋</p>
          <div className="qr-image" dangerouslySetInnerHTML={{ __html: svg }} />
          <p className="qr-caption">
            Отсканируйте камерой — и увидите, кто ещё в {/[«"]/.test(venueName) ? venueName : `«${venueName}»`} хочет
            пообщаться, поиграть или перекусить вместе
          </p>
          <p className="qr-brand">Рядом · @{methods.botUsername}</p>
        </div>
        <div className="qr-actions">
          <button type="button" className="btn btn-primary" onClick={() => window.print()}>
            Распечатать
          </button>
          <button type="button" className="btn btn-secondary" onClick={download}>
            Скачать SVG
          </button>
          <button type="button" className="btn btn-ghost" onClick={copy}>
            {copied ? 'Ссылка скопирована' : 'Копировать ссылку'}
          </button>
        </div>
      </div>
      <Banner kind="info">
        QR работает и без Wi‑Fi: гости с мобильным интернетом тоже попадут в ваше заведение. Ссылка постоянная — её можно
        разместить на столиках, в меню или в соцсетях (но тогда «отметиться» смогут и те, кто не внутри).
      </Banner>
    </div>
  );
}

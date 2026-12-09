'use client';

import { emailProviderUrl, mailboxDomain, type EmailProvider } from '@/lib/email-provider';
import type { MailboxOption } from '@/app/api/mailboxes/route';
import type { CollagePage } from '@/lib/collage';
import { loadHistory, recordUploads, type UploadRecord } from '@/lib/history';
import { counted } from '@/lib/plural';
import type { ListingStats, UploadResult } from '@/lib/marketplaces/types';
import type { ImageHostingCheck } from '@/lib/marketplaces/image-hosting';
import { prepareMarketplaceImages } from '@/lib/publish-images';
import { useEffect, useState } from 'react';

interface MarketplaceInfo {
  id: string;
  label: string;
  configured: boolean;
  missing: string[];
}

interface Props {
  accountId: string;
  displayName: string;
  stats: ListingStats;
  title: string;
  description: string;
  buyerNote: string;
  onBuyerNote: (value: string) => void;
  /** Rendered collage pages, published one at a time before the offer. */
  pages: CollagePage[];
  collageBusy: boolean;
  itemCount: number;
  /** Fires once a real offer is created, so the step bar can tick over. */
  onUploaded?: () => void;
}

/**
 * Creates the offer on the marketplaces.
 *
 * Two things are deliberate. The dry run and the real publish are separate
 * cards with different colour and different wording, because the difference
 * has to read before the click, not after. And the collage pages are published
 * one at a time ahead of the create call, so a large locker is not capped by
 * what a single request body carries.
 */
export function UploadPanel({
  accountId,
  displayName,
  stats,
  title,
  description,
  buyerNote,
  onBuyerNote,
  pages,
  collageBusy,
  itemCount,
  onUploaded,
}: Props) {
  const [markets, setMarkets] = useState<MarketplaceInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [vbucksOverride, setVbucksOverride] = useState('');
  useEffect(() => setVbucksOverride(''), [accountId]);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [providerMailbox, setProviderMailbox] = useState<{ email: string; provider: EmailProvider } | null>(null);
  const emailProvider = providerMailbox?.email === email.trim().toLowerCase() ? providerMailbox.provider : 'auto';
  useEffect(() => {
    const address = email.trim().toLowerCase();
    if (!mailboxDomain(address)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetch('/api/email-provider', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: address }),
      }).then(async response => {
        if (!response.ok) return;
        const data = await response.json() as { provider: EmailProvider };
        if (!cancelled) setProviderMailbox({ email: address, provider: data.provider });
      }).catch(() => {});
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [email]);
  /** Адрес, подставленный из бота, — подпись под полями автовыдачи. */
  const [mailboxNote, setMailboxNote] = useState<string | null>(null);
  const [dealId, setDealId] = useState<string | null>(null);
  const [dealLabel, setDealLabel] = useState('');
  const [dealReady, setDealReady] = useState(false);
  /** Ящики продавца: их заводят в боте заранее, здесь остаётся выбрать нужный. */
  const [boxes, setBoxes] = useState<MailboxOption[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState(0);
  const [results, setResults] = useState<UploadResult[]>([]);
  const [imageHosting, setImageHosting] = useState<ImageHostingCheck>();
  const [checkingImages, setCheckingImages] = useState(false);
  const [mailboxWarning, setMailboxWarning] = useState<string>();
  const [error, setError] = useState<string | null>(null);

  /**
   * Почта продажи подставляется сама.
   *
   * Ящик заводят и закрепляют в боте раньше, чем дело доходит до оффера, а
   * переносить адрес с паролем руками — верный способ однажды выдать
   * покупателю чужой ящик. Заполняются только пустые поля: то, что продавец
   * вписал сам, важнее.
   */
  useEffect(() => {
    let cancelled = false;
    const selectedDeal = new URLSearchParams(window.location.search).get('dealId');
    setDealId(selectedDeal);
    void (async () => {
      try {
        const list = selectedDeal ? { boxes: [] } : await fetch('/api/mailboxes')
          .then((r) => (r.ok ? r.json() : { boxes: [] }))
          .catch(() => ({ boxes: [] }));
        if (!cancelled) setBoxes((list as { boxes?: MailboxOption[] }).boxes ?? []);

        const response = await fetch(`/api/mailbox${selectedDeal ? `?dealId=${encodeURIComponent(selectedDeal)}` : ''}`);
        if (!response.ok) { if (selectedDeal) throw new Error('Сделка недоступна. Откройте карточку в боте заново.'); return; }
        const data = (await response.json()) as { found?: boolean; address?: string; password?: string | null; label?: string; provider?: string };
        if (cancelled) return;
        if (!data.found || !data.address) { if (selectedDeal) throw new Error('Не найдена почта выбранной сделки.'); return; }
        setEmail((current) => current || data.address!);
        setEmailPassword((current) => current || data.password || '');
        setMailboxNote(data.address);
        setProviderMailbox({ email: data.address.toLowerCase(), provider: data.provider === 'firstmail' ? 'firstmail' : 'auto' });
        if (selectedDeal) { setDealLabel(data.label || ''); setDealReady(true); setLogin(current => current || data.address!); }
      } catch (error) {
        if (selectedDeal && !cancelled) setError((error as Error).message);
        // Бот недоступен — поля просто останутся пустыми.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [history, setHistory] = useState<UploadRecord[]>([]);

  useEffect(() => {
    setHistory(loadHistory());
    fetch('/api/marketplaces')
      .then((response) => response.json() as Promise<{ marketplaces?: MarketplaceInfo[] }>)
      .then((body) => {
        const list = body.marketplaces ?? [];
        setMarkets(list);
        setSelected(list.filter((market) => market.configured).map((market) => market.id));
      })
      .catch(() => setMarkets([]));
  }, []);

  async function checkImages() {
    setCheckingImages(true);
    setImageHosting(undefined);
    try {
      const response = await fetch('/api/marketplaces?check=image-hosting');
      if (!response.ok) throw new Error();
      setImageHosting(await response.json() as ImageHostingCheck);
    } catch {
      setImageHosting({ ok: false, error: 'Не удалось проверить хранилище GameBoost. Обновите мини-приложение и повторите попытку.' });
    } finally {
      setCheckingImages(false);
    }
  }

  async function submit(dryRun: boolean) {
    if (!dryRun && dealId && !dealReady) { setError('Дождитесь загрузки почты выбранной сделки или откройте карточку в боте заново.'); return; }
    setError(null);
    setResults([]);
    setImageHosting(undefined);
    setMailboxWarning(undefined);
    setShare(0);
    setBusy(dryRun ? 'Собираем payload…' : 'Готовим картинки…');

    try {
      const { imageUrls, eldoradoImages, ready, failures } = dryRun
        ? { imageUrls: [], eldoradoImages: [], ready: selected, failures: [] }
        : await prepareMarketplaceImages(selected, pages, accountId, (label, share) => {
          setBusy(label); setShare(share * 0.8);
        });
      if (!dryRun) {
        setBusy('Создаём офферы…');
        setShare(0.85);
      }

      let published: UploadResult[] = [];
      if (ready.length) {
        const response = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            accountId,
            dealId: dealId || undefined,
            displayName,
            stats: {
              ...stats,
              vbucks: stats.vbucks ?? (vbucksOverride.trim() ? Number(vbucksOverride) : undefined),
            },
            title,
            description,
            price: Number(price),
            currency,
            marketplaces: ready,
            dryRun,
            checkImageHosting: dryRun,
            credentials: { login, password, email, emailPassword, emailProvider, notes: buyerNote },
            imageUrls,
            eldoradoImages,
          }),
        });

        const body = (await response.json().catch(() => null)) as {
          results?: UploadResult[];
          imageHosting?: ImageHostingCheck;
          mailboxWarning?: string;
          error?: string;
        } | null;
        if (!body) throw new Error('Сервис публикации вернул неожиданный ответ (HTTP ' + response.status + ').');
        if (!response.ok) throw new Error(body.error ?? 'Загрузка не удалась');

        published = body.results ?? [];
        setImageHosting(body.imageHosting);
        setMailboxWarning(body.mailboxWarning);
      }
      const list = [...published, ...failures];
      setShare(1);
      setResults(list);
      if (!dryRun) {
        setHistory(
          recordUploads(list, { displayName, price: Number(price), currency, itemCount }),
        );
        if (list.some((entry) => entry.ok)) {
          onUploaded?.();
          // A retry after partial success must not duplicate successful offers.
          if (list.some((entry) => !entry.ok)) {
            setSelected(list.filter((entry) => !entry.ok).map((entry) => entry.marketplace));
          }
        }
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Загрузка не удалась');
    } finally {
      setBusy(null);
    }
  }

  const canDryRun = selected.length > 0 && Number(price) > 0 && title.trim().length > 0;
  const invalidMailbox = Boolean(email.trim() && !mailboxDomain(email));
  const canUpload = canDryRun && login.trim().length > 0 && password.length > 0 && pages.length > 0 &&
    !collageBusy && !invalidMailbox;
  const uploading = busy !== null;

  return (
    <div className="pane">
      {dealId && <p className="muted">Сделка из бота: {dealLabel || dealId}. Проверьте, что открыт нужный аккаунт Fortnite.</p>}
      <div className="chips" style={{ marginBottom: 12 }}>
        {markets.map((market) => (
          <button
            key={market.id}
            className="chip"
            data-active={selected.includes(market.id)}
            onClick={() =>
              setSelected((current) =>
                current.includes(market.id)
                  ? current.filter((id) => id !== market.id)
                  : [...current, market.id],
              )
            }
            title={market.configured ? '' : `Не задано: ${market.missing.join(', ')}`}
          >
            {market.label}
            {!market.configured && <span className="count">нет ключа</span>}
          </button>
        ))}
        {!markets.length && <span className="note">Площадки не отвечают.</span>}
      </div>
      {selected.includes('gameboost') && (
        <div style={{ marginBottom: 12 }}>
          <button className="btn secondary small" onClick={checkImages} disabled={checkingImages || uploading}>
            {checkingImages ? 'Проверяем хранилище…' : 'Проверить хранилище GameBoost'}
          </button>
          {imageHosting && (
            <p className={imageHosting.ok ? 'note' : 'error'} role="status" style={{ margin: '8px 0 0' }}>
              {imageHosting.ok ? 'GameBoost: доступ к Vercel Blob подтверждён.' : imageHosting.error}
            </p>
          )}
        </div>
      )}

      <div className="row">
        <input
          type="text"
          inputMode="decimal"
          placeholder="Цена"
          value={price}
          onChange={(event) => setPrice(event.target.value.replace(',', '.'))}
          style={{ width: 110 }}
        />
        <select value={currency} onChange={(event) => setCurrency(event.target.value)}>
          <option value="USD">USD</option>
          <option value="EUR">EUR</option>
          <option value="RUB">RUB</option>
        </select>
      </div>
      <p className="note" style={{ margin: '8px 0 12px' }}>
        GameBoost считает в евро и не принимает меньше 0.99 — валюта здесь для Eldorado.
      </p>
      {selected.includes('eldorado') && stats.vbucks == null && (
        <label className="note" style={{ display: 'grid', gap: 6, marginBottom: 14 }}>
          Баланс В-Баксов не прочитан. Укажите фактическое количество для Eldorado.
          <input
            type="number"
            min={0}
            max={50000}
            step={1}
            placeholder="В-Баксы, например 1500"
            value={vbucksOverride}
            onChange={(event) => setVbucksOverride(event.target.value)}
          />
        </label>
      )}

      <details className="pack" open style={{ marginBottom: 14 }}>
        <summary>
          Данные автовыдачи <span>— уходят только на площадку</span>
        </summary>
        <div className="row" style={{ marginTop: 12 }}>
          <input
            type="text"
            placeholder="Логин Epic"
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            autoComplete="off"
            style={{ flex: '1 1 45%', minWidth: 0, background: 'var(--surface)' }}
          />
          <input
            type="text"
            placeholder="Пароль"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="off"
            style={{ flex: '1 1 45%', minWidth: 0, background: 'var(--surface)' }}
          />
          {boxes.length > 0 && (
            <select
              value={email}
              onChange={(event) => {
                const picked = boxes.find((box) => box.address === event.target.value);
                setEmail(event.target.value);
                // Пароль идёт вместе с адресом: порознь их и путают.
                if (picked) setEmailPassword(picked.password ?? '');
                setProviderMailbox(picked ? { email: picked.address.toLowerCase(), provider: picked.provider === 'firstmail' ? 'firstmail' : 'auto' } : null);
                setMailboxNote(picked ? picked.address : null);
              }}
              style={{ flex: '1 1 100%', minWidth: 0, background: 'var(--surface)' }}
            >
              <option value="">Свободные ящики из бота…</option>
              {boxes.map((box) => (
                <option key={box.dealId} value={box.address}>
                  {box.address}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            placeholder="Почта аккаунта"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="off"
            aria-invalid={invalidMailbox}
            style={{ flex: '1 1 45%', minWidth: 0, background: 'var(--surface)' }}
          />
          <input
            type="text"
            placeholder="Пароль от почты"
            value={emailPassword}
            onChange={(event) => setEmailPassword(event.target.value)}
            autoComplete="off"
            style={{ flex: '1 1 45%', minWidth: 0, background: 'var(--surface)' }}
          />
          {invalidMailbox && (
            <p className="error" style={{ flex: '1 1 100%', margin: 0 }}>
              Укажите полный адрес почты, например name@example.com.
            </p>
          )}
          {email && !invalidMailbox && <p className="muted" style={{ flex: '1 1 100%', margin: 0, fontSize: 12.5 }}>
            Provider URL: <a href={emailProviderUrl(email, emailProvider)} target="_blank" rel="noreferrer">{emailProviderUrl(email, emailProvider)}</a>
          </p>}
          {mailboxNote && (
            <p className="muted" style={{ flex: '1 1 100%', margin: 0, fontSize: 12.5 }}>
              Почта подставлена из бота — за этой продажей закреплён {mailboxNote}.
            </p>
          )}
          {selected.includes('eldorado') && (
            <p className="muted" style={{ flex: '1 1 100%', margin: 0, fontSize: 12.5 }}>
              Eldorado: передайте покупателю рабочую почту и пароль от неё. Коды подтверждения Epic
              должны приходить на эту почту; доступ через отдельное приложение 2FA нужно настроить до продажи.
            </p>
          )}
          <textarea
            aria-label="Примечание покупателю"
            placeholder="Примечание покупателю"
            rows={3}
            value={buyerNote}
            onChange={(event) => onBuyerNote(event.target.value)}
            style={{ flex: '1 1 100%', minWidth: 0, background: 'var(--surface)' }}
          />
        </div>
      </details>

      <div style={{ display: 'grid', gap: 10 }}>
        <div className="action-card">
          <div className="spread" style={{ flexWrap: 'nowrap' }}>
            <div>
              <div className="title">Пробный прогон</div>
              <div className="hint">Показывает payload. Ничего не создаёт.</div>
            </div>
            <button
              className="btn secondary small"
              onClick={() => submit(true)}
              disabled={!canDryRun || uploading || checkingImages}
              style={{ whiteSpace: 'nowrap' }}
            >
              Проверить
            </button>
          </div>
        </div>

        <div className="action-card" data-live="true">
          <div className="spread" style={{ flexWrap: 'nowrap' }}>
            <div>
              <div className="title">Выставить оффер</div>
              <div className="hint">
                Создаст реальные офферы · {selected.length}{' '}
                {selected.length === 1 ? 'площадка' : 'площадки'} · {price || '0'} {currency}
              </div>
            </div>
            <button
              className="btn"
              onClick={() => submit(false)}
              disabled={!canUpload || uploading || checkingImages || Boolean(dealId && !dealReady)}
              data-busy={uploading ? true : undefined}
              style={{ whiteSpace: 'nowrap' }}
            >
              {uploading ? 'Выставляем…' : 'Выставить'}
            </button>
          </div>

          {uploading && (
            <>
              <div className="meter" data-sweep="true" style={{ marginTop: 10, background: 'var(--accent-border)' }}>
                <i style={{ transform: `scaleX(${share.toFixed(2)})`, transition: 'transform 400ms linear' }} />
              </div>
              <div className="hint" style={{ marginTop: 5 }}>{busy}</div>
            </>
          )}
        </div>
      </div>

      {collageBusy && <p className="note" style={{ marginTop: 10 }}>Дождитесь окончания рендера коллажа.</p>}
      {!collageBusy && !pages.length && (
        <p className="note" style={{ marginTop: 10 }}>
          Для реальной загрузки сначала соберите коллаж.
        </p>
      )}

      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}
      {mailboxWarning && <p className="note" role="status">Автовыдача в пробном прогоне не подтверждена. {mailboxWarning}</p>}

      {results.map((result) => (
        <div
          key={result.marketplace}
          className="result"
          data-kind={result.ok ? (result.dryRun ? 'dry' : 'ok') : 'fail'}
        >
          <div className="spread" style={{ flexWrap: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span className="icon">{result.ok ? '✓' : '!'}</span>
              <b style={{ font: '650 13.5px/1.3 system-ui' }}>
                {result.label} —{' '}
                {result.ok ? (result.dryRun ? 'payload собран' : 'оффер создан') : 'ошибка'}
              </b>
            </div>
            {result.offerUrl && (
              <a href={result.offerUrl} target="_blank" rel="noreferrer">
                открыть оффер
              </a>
            )}
          </div>
          {result.error && <p className="note" style={{ marginTop: 6 }}>{result.error}</p>}
          {result.sentPayload !== undefined && (
            <details>
              <summary className="note" style={{ cursor: 'pointer', marginTop: 6 }}>
                Что уходит на площадку
              </summary>
              <pre>{JSON.stringify(result.sentPayload, null, 2)}</pre>
            </details>
          )}
        </div>
      ))}

      {history.length > 0 && (
        <details style={{ marginTop: 14 }}>
          <summary className="note" style={{ cursor: 'pointer' }}>
            История загрузок ({history.length})
          </summary>
          <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
            {history.slice(0, 20).map((record) => (
              <div key={`${record.at}-${record.marketplace}`} className="note">
                {new Date(record.at).toLocaleString('ru-RU')} · {record.label} ·{' '}
                {record.ok ? 'ок' : 'ошибка'} · {record.price} {record.currency} ·{' '}
                {counted(record.itemCount, 'предмет', 'предмета', 'предметов')}
                {record.offerUrl && (
                  <>
                    {' · '}
                    <a href={record.offerUrl} target="_blank" rel="noreferrer">
                      оффер
                    </a>
                  </>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

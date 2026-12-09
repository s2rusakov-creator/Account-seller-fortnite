'use client';

import { CollagePanel } from '@/components/CollagePanel';
import { EpicConnect } from '@/components/EpicConnect';
import { applyFilter, EMPTY_FILTER, Filters, filterLabel, type FilterState } from '@/components/Filters';
import { Guide, useGuide } from '@/components/Guide';
import { ItemGrid } from '@/components/ItemGrid';
import { ListingPanel } from '@/components/ListingPanel';
import { ManualPicker } from '@/components/ManualPicker';
import { ScreenshotRedactor } from '@/components/ScreenshotRedactor';
import { StatsStrip } from '@/components/StatsStrip';
import { UploadPanel } from '@/components/UploadPanel';
import type { CollagePage } from '@/lib/collage';
import { DEFAULT_COLLAGE_OPTIONS, type CollageOptions } from '@/lib/collage-plan';
import { compareItems } from '@/lib/fortnite/rarity';
import type { LockerResult } from '@/lib/fortnite/types';
import { breakdown, buildDescription, buildTitle, headlineItems } from '@/lib/listing';
import { DEFAULT_BUYER_NOTE } from '@/lib/marketplaces/buyer-note';
import { clearLocker, loadLocker, saveLocker } from '@/lib/session-store';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Tiles rendered before the grid asks the seller to show more. */
const FIRST_PAGE = 600;

/** How long the arrival animation runs before the page settles down. */
const ARRIVAL_MS = 1100;

type Tab = 'collage' | 'listing' | 'offer' | 'screenshot';

export default function Home() {
  /**
   * Высота панели шагов — в переменную, а не в константу.
   *
   * Панель закреплена внизу и на узком экране переносится в две-три строки:
   * в Telegram она вырастает вдвое против расчётных 96 пикселей, и нижняя
   * часть страницы — как раз кнопки «Выберите файл» и подсказки — оказывалась
   * под ней. Меряем настоящую высоту и отдаём её вёрстке.
   */
  const stepbarRef = useRef<HTMLDivElement | null>(null);
  const [locker, setLocker] = useState<LockerResult | null>(null);

  useEffect(() => {
    const bar = stepbarRef.current;
    if (!bar) {
      // Панели нет — и отступ под неё не нужен, иначе внизу повиснет пустота.
      document.documentElement.style.removeProperty('--stepbar-h');
      return;
    }
    const apply = () => {
      document.documentElement.style.setProperty('--stepbar-h', `${bar.offsetHeight}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [locker]);

  const [filter, setFilter] = useState<FilterState>(EMPTY_FILTER);
  const [limit, setLimit] = useState(FIRST_PAGE);
  const [collageOptions, setCollageOptions] = useState<CollageOptions>(DEFAULT_COLLAGE_OPTIONS);
  const [collage, setCollage] = useState<{ key: string; pages: CollagePage[] } | null>(null);
  const [cover, setCover] = useState<{ hideName: boolean; page: CollagePage } | null>(null);
  const [collageBusy, setCollageBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [buyerNote, setBuyerNote] = useState(DEFAULT_BUYER_NOTE);
  const [manual, setManual] = useState(false);
  const [tab, setTab] = useState<Tab>('collage');
  const [offerOpened, setOfferOpened] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  /** True for one second after a locker lands — drives the cascade and count-up. */
  const [arriving, setArriving] = useState(false);
  const guide = useGuide();

  const onLocker = useCallback((result: LockerResult) => {
    setLocker(result);
    setBuyerNote(DEFAULT_BUYER_NOTE);
    setFilter(EMPTY_FILTER);
    setLimit(FIRST_PAGE);
    setCollageOptions(DEFAULT_COLLAGE_OPTIONS);
    setCollage(null);
    setCover(null);
    setCollageBusy(false);
    setManual(false);
    setTab('collage');
    setOfferOpened(false);
    setUploaded(false);
    setArriving(true);
    saveLocker(result);
  }, []);

  // The arrival animation is a one-shot: it must not replay when a filter
  // moves, so it is switched off on a timer rather than derived from state.
  useEffect(() => {
    if (!arriving) return;
    const timer = setTimeout(() => setArriving(false), ARRIVAL_MS);
    return () => clearTimeout(timer);
  }, [arriving]);

  // Restored after mount rather than during render: localStorage does not
  // exist on the server, and seeding state from it would not match the HTML
  // React rendered there. A restored locker does not animate in — nothing
  // arrived, it was already here.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('dealId')) return;
    const saved = loadLocker();
    if (saved) setLocker(saved);
  }, []);

  // Sorted once per read: a locker of a few thousand items is not something to
  // re-sort on every keystroke in the search box.
  const sorted = useMemo(() => (locker ? [...locker.items].sort(compareItems) : []), [locker]);
  const filtered = useMemo(() => applyFilter(sorted, filter), [sorted, filter]);
  const label = filterLabel(filter);

  const { mode, selectedTypes, hideName } = collageOptions;
  const collageKey = JSON.stringify([
    mode, hideName, filter.rarity, filter.season, filter.search.trim(),
    mode === 'type' ? selectedTypes?.slice().sort() ?? null : filter.type,
  ]);
  const currentCollage = collage?.key === collageKey ? collage.pages : [];
  const currentCover = cover?.hideName === hideName ? cover.page : null;
  const pages = currentCover ? [currentCover, ...currentCollage] : currentCollage;
  const offerPages = collage && !currentCollage.length ? [] : pages;

  useEffect(() => {
    if (!locker) return;
    setTitle(buildTitle(locker, locker.items));
    setDescription(buildDescription(locker, locker.items));
  }, [locker]);

  /** What the marketplaces are told about the account. */
  const listingStats = useMemo(() => {
    if (!locker) return {};
    const { byType, ogCount } = breakdown(sorted);
    const counts = new Map(byType.map(({ key, count }) => [key, count]));
    return {
      totalItems: sorted.length,
      outfitCount: counts.get('outfit') ?? 0,
      emoteCount: counts.get('emote') ?? 0,
      pickaxeCount: counts.get('pickaxe') ?? 0,
      backblingCount: counts.get('backpack') ?? 0,
      gliderCount: counts.get('glider') ?? 0,
      wrapCount: counts.get('wrap') ?? 0,
      loadingScreenCount: counts.get('loadingscreen') ?? 0,
      sprayCount: counts.get('spray') ?? 0,
      ogCount,
      notable: headlineItems(sorted),
      accountLevel: locker.stats.accountLevel,
      seasonLevel: locker.stats.seasonLevel,
      seasonsPlayed: locker.stats.pastSeasons.length || undefined,
      wins: locker.stats.lifetimeWins,
      vbucks: locker.stats.vbucks,
      platforms: locker.account?.platforms,
      emailVerified: locker.account?.emailVerified,
      canChangeName: locker.account?.canChangeName,
    };
  }, [locker, sorted]);

  function reset() {
    setLocker(null);
    setFilter(EMPTY_FILTER);
    setCollageOptions(DEFAULT_COLLAGE_OPTIONS);
    setCollage(null);
    setCover(null);
    setCollageBusy(false);
    setManual(false);
    clearLocker();
  }

  function openTab(next: Tab) {
    if (next === 'offer') setOfferOpened(true);
    setTab(next);
  }

  const tabs: { id: Tab; label: string; hint: string }[] = [
    { id: 'collage', label: 'Коллаж', hint: offerPages.length ? `${offerPages.length} стр.` : 'не собран' },
    { id: 'listing', label: 'Текст', hint: 'готов' },
    { id: 'offer', label: 'Оффер', hint: uploaded ? 'создан' : 'не выставлен' },
    { id: 'screenshot', label: 'Скриншот', hint: 'из игры' },
  ];

  const steps: { n: string; label: string; done: boolean; go: () => void }[] = [
    { n: '1', label: 'Аккаунт', done: true, go: () => window.scrollTo({ top: 0, behavior: 'smooth' }) },
    { n: '2', label: 'Предметы', done: true, go: () => window.scrollTo({ top: 0, behavior: 'smooth' }) },
    { n: '3', label: 'Коллаж', done: offerPages.length > 0, go: () => openTab('collage') },
    { n: '4', label: 'Оффер', done: uploaded, go: () => openTab('offer') },
  ];

  return (
    <main className="page">
      <header className="top">
        <div className="brand">
          <div className="mark">FN</div>
          <div>
            <h1>Fortnite — плашки раздевалки</h1>
            <div className="sub">
              Читает косметику аккаунта и собирает сетку, коллажи, объявление и офферы.
            </div>
          </div>
        </div>
        <div className="row">
          <button className="btn secondary small" onClick={guide.open}>
            Инструкция
          </button>
          {locker && (
            <button className="btn secondary small" onClick={reset}>
              Другой аккаунт
            </button>
          )}
        </div>
      </header>

      <Guide state={guide} />

      {!locker && !manual && (
        <>
          <EpicConnect onLocker={onLocker} />
          <p className="note">
            <button className="btn secondary small" onClick={() => setManual(true)}>
              Отметить вручную
            </button>{' '}
            — если входить в Epic не хочется: список собирается по каталогу, без уровня и В-Баксов.
            {process.env.NODE_ENV !== 'production' && (
              <>
                {' '}
                <button
                  className="btn secondary small"
                  onClick={async () => {
                    const response = await fetch('/api/demo?size=600');
                    const body = (await response.json()) as { locker?: LockerResult };
                    if (body.locker) onLocker(body.locker);
                  }}
                >
                  Демо
                </button>
              </>
            )}
          </p>
        </>
      )}

      {!locker && manual && <ManualPicker onLocker={onLocker} onCancel={() => setManual(false)} />}

      {locker && (
        <>
          <StatsStrip locker={locker} items={sorted} arriving={arriving} />

          {/*
            Two columns, not a stack of seven cards. The grid is what the
            seller keeps looking at, so it stays put on the left while the
            right-hand column swaps between collage, text and offer — the old
            layout put a long scroll between the items and the button that
            publishes them.
          */}
          <div className="workspace">
            <section>
              <div className="filters-sticky">
                <div className="card" style={{ margin: 0, padding: '14px 16px' }}>
                  <div className="spread" style={{ alignItems: 'baseline', marginBottom: 10 }}>
                    <h2 className="section-title" style={{ margin: 0 }}>
                      Предметы
                    </h2>
                    <span className="note" style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {filtered.length === sorted.length
                        ? `${sorted.length} шт.`
                        : `${filtered.length} из ${sorted.length} — ${label}`}
                    </span>
                  </div>

                  <Filters
                    items={sorted}
                    filter={filter}
                    onChange={(next) => {
                      setFilter(next);
                      setLimit(FIRST_PAGE);
                    }}
                  />
                </div>
              </div>

              <ItemGrid items={filtered.slice(0, limit)} arriving={arriving} />

              {filtered.length > limit && (
                <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
                  <button className="btn secondary" onClick={() => setLimit(filtered.length)}>
                    Показать остальные {filtered.length - limit}
                  </button>
                </div>
              )}
            </section>

            <aside className="side">
              <div className="tabs">
                {tabs.map((entry) => (
                  <button
                    key={entry.id}
                    data-active={tab === entry.id}
                    onClick={() => openTab(entry.id)}
                  >
                    <span>{entry.label}</span>
                    <span className="hint">{entry.hint}</span>
                  </button>
                ))}
              </div>

              <div hidden={tab !== 'collage'}>
                <CollagePanel
                  key={`${locker.accountId}:${locker.readAt}`}
                  locker={locker}
                  items={filtered}
                  allItems={sorted}
                  filter={filter}
                  options={collageOptions}
                  onOptionsChange={setCollageOptions}
                  pages={pages}
                  outdated={Boolean(collage?.pages.length && collage.key !== collageKey)}
                  onCollageStart={() => {
                    setCollage((current) => current?.key === collageKey ? current : { key: collageKey, pages: [] });
                  }}
                  onCollage={(rendered) => setCollage({ key: collageKey, pages: rendered })}
                  onCover={(page) => setCover({ hideName, page })}
                  onBusyChange={setCollageBusy}
                />
              </div>
              {tab === 'listing' && (
                <ListingPanel
                  locker={locker}
                  items={sorted}
                  title={title}
                  description={description}
                  onTitle={setTitle}
                  onDescription={setDescription}
                />
              )}
              {offerOpened && (
                <div hidden={tab !== 'offer'}>
                  <UploadPanel
                    accountId={locker.accountId}
                    displayName={locker.displayName}
                    stats={listingStats}
                    title={title}
                    description={description}
                    buyerNote={buyerNote}
                    onBuyerNote={setBuyerNote}
                    pages={offerPages}
                    collageBusy={collageBusy}
                    itemCount={sorted.length}
                    onUploaded={() => setUploaded(true)}
                  />
                </div>
              )}
              {tab === 'screenshot' && <ScreenshotRedactor />}
            </aside>
          </div>

          <div className="stepbar" ref={stepbarRef}>
            <div className="inner">
              <div className="steps-row">
                {steps.map((step) => (
                  <button
                    key={step.n}
                    className="step"
                    data-done={step.done}
                    onClick={step.go}
                  >
                    <span className="n">{step.n}</span>
                    <span className="label">{step.label}</span>
                  </button>
                ))}
              </div>
              <div className="row" style={{ marginLeft: 'auto' }}>
                <span className="note" style={{ textAlign: 'right' }}>
                  {offerPages.length
                    ? `Коллаж готов: ${offerPages.length} стр.`
                    : 'Осталось: собрать коллаж'}
                </span>
                <button className="btn" onClick={() => openTab('offer')}>
                  К офферу
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </main>
  );
}

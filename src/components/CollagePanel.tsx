'use client';

import { applyFilter, filterLabel, type FilterState } from '@/components/Filters';
import { ITEMS_PER_PAGE, pageCount, renderCollage, type CollagePage } from '@/lib/collage';
import { GROUP_LABELS, planCollages, type GroupMode } from '@/lib/collage-plan';
import { download, toCsv, toJson, toTextList } from '@/lib/export';
import { englishAccountName } from '@/lib/fortnite/english';
import { typeLabel } from '@/lib/fortnite/rarity';
import { counted, plural } from '@/lib/plural';
import { renderProfileCard } from '@/lib/profile-card';
import type { LockerResult, OwnedItem } from '@/lib/fortnite/types';
import { useEffect, useMemo, useRef, useState } from 'react';

interface Props {
  locker: LockerResult;
  items: OwnedItem[];
  allItems: OwnedItem[];
  filter: FilterState;
  pages: CollagePage[];
  onPages: (pages: CollagePage[]) => void;
  onBusyChange: (busy: boolean) => void;
}

export function CollagePanel({ locker, items, allItems, filter, pages, onPages, onBusyChange }: Props) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [hideName, setHideName] = useState(true);
  const [mode, setMode] = useState<GroupMode>('single');
  const [selectedTypes, setSelectedTypes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const sourceItems = useMemo(
    () => mode === 'type' && filter.type ? applyFilter(allItems, { ...filter, type: null }) : items,
    [allItems, filter, items, mode],
  );
  const availableGroups = useMemo(
    () => planCollages(sourceItems, mode, filterLabel(filter, 'en')),
    [filter, mode, sourceItems],
  );
  const groups = mode === 'type' && selectedTypes
    ? availableGroups.filter((group) => selectedTypes.includes(group.key))
    : availableGroups;
  const collageItems = mode === 'type' && selectedTypes
    ? sourceItems.filter((item) => selectedTypes.includes(item.type))
    : sourceItems;
  const totalPages = groups.reduce((sum, group) => sum + pageCount(group.items.length), 0);

  function toggleType(type: string) {
    setSelectedTypes((current) => current?.includes(type)
      ? current.filter((entry) => entry !== type)
      : [...(current ?? []), type]);
  }

  async function render() {
    setError(null);
    onBusyChange(true);
    // The profile card survives a re-render of the collage: it is built from
    // the whole account rather than the current filter, so re-rendering the
    // pages says nothing about whether it is still correct.
    const card = pages.filter((page) => page.filename.startsWith('fortnite-profile'));
    onPages(card);
    setProgress({ done: 0, total: totalPages });

    try {
      const rendered: CollagePage[] = [...card];
      let done = 0;
      for (const group of groups) {
        const groupPages = await renderCollage(group.items, {
          displayName: englishAccountName(locker.displayName, locker.manual),
          filterLabel: group.label,
          hideName,
          onProgress: () => setProgress({ done: ++done, total: totalPages }),
        });
        if (!mounted.current) return;
        rendered.push(...groupPages);
        // Handing pages over as each group finishes means a seller can start
        // looking at the skins page while the emotes are still rendering.
        onPages([...rendered]);
      }
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Не удалось собрать коллаж');
    } finally {
      if (mounted.current) {
        setProgress(null);
        onBusyChange(false);
      }
    }
  }

  /**
   * The card goes in front of the collage pages, because a marketplace shows
   * the first image as the listing's cover and a wall of tiles is a poor one.
   */
  async function renderCard() {
    setError(null);
    onBusyChange(true);
    setProgress({ done: 0, total: 1 });
    try {
      const card = await renderProfileCard({ locker, items: allItems, hideName });
      if (!mounted.current) return;
      onPages([card, ...pages.filter((page) => !page.filename.startsWith('fortnite-profile'))]);
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Не удалось собрать карточку');
    } finally {
      if (mounted.current) {
        setProgress(null);
        onBusyChange(false);
      }
    }
  }

  function downloadPage(page: CollagePage) {
    fetch(page.dataUrl)
      .then((response) => response.blob())
      .then((blob) => download(page.filename, blob));
  }

  const busy = progress !== null;

  return (
    <div className="pane">
      <p className="note" style={{ margin: '0 0 12px' }}>
        {counted(collageItems.length, 'предмет', 'предмета', 'предметов')} —{' '}
        {counted(totalPages, 'страница', 'страницы', 'страниц')} по {ITEMS_PER_PAGE}{' '}
        {plural(ITEMS_PER_PAGE, 'плашке', 'плашки', 'плашек')}, 2560×1440
        {groups.length > 1 && `, ${counted(groups.length, 'набор', 'набора', 'наборов')}`}.
      </p>

      <div className="row" style={{ marginBottom: 12 }}>
        <select
          aria-label="Формат коллажа"
          value={mode}
          disabled={busy}
          onChange={(event) => setMode(event.target.value as GroupMode)}
        >
          {(Object.keys(GROUP_LABELS) as GroupMode[]).map((key) => (
            <option key={key} value={key}>
              {GROUP_LABELS[key]}
            </option>
          ))}
        </select>
        <label className="note" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            checked={hideName}
            disabled={busy}
            onChange={(event) => setHideName(event.target.checked)}
          />
          скрыть ник
        </label>
      </div>

      {mode === 'type' && availableGroups.length > 0 && (
        <div className="chips" role="group" aria-label="Типы предметов для коллажа" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="chip"
            aria-pressed={selectedTypes === null}
            data-active={selectedTypes === null}
            disabled={busy}
            onClick={() => setSelectedTypes(null)}
          >
            Все типы
          </button>
          {availableGroups.map((group) => {
            const selected = selectedTypes?.includes(group.key) ?? false;
            return (
              <button
                type="button"
                key={group.key}
                className="chip"
                aria-pressed={selected}
                data-active={selected}
                disabled={busy}
                onClick={() => toggleType(group.key)}
              >
                {typeLabel(group.key)} <span className="count">{group.items.length}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="row">
        <button className="btn secondary" onClick={renderCard} disabled={busy || !allItems.length}>
          Карточка профиля
        </button>
        <button
          className="btn"
          onClick={render}
          disabled={busy || !collageItems.length}
          data-busy={busy ? true : undefined}
          style={{ flex: '1 1 150px' }}
        >
          {progress ? `Рендер ${progress.done}/${progress.total}…` : 'Собрать коллаж'}
        </button>
      </div>

      {progress && (
        <div className="meter" data-sweep="true" style={{ marginTop: 12 }}>
          <i
            style={{
              transform: `scaleX(${(progress.done / Math.max(1, progress.total)).toFixed(3)})`,
              transition: 'transform 320ms cubic-bezier(.2,.7,.3,1)',
            }}
          />
        </div>
      )}

      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}

      {/*
        The one deliberately dark block on a light page. These are the pictures
        that go onto the marketplace, and they are rendered on dark because
        Fortnite art is cut for it — so the frame says as much rather than
        letting them read as a styling mistake.
      */}
      <div className="render-frame">
        <header>
          <b>Рендер объявления</b>
          <span>тёмный фон — так требует выдача</span>
        </header>
        <div className="previews">
          {pages.map((page) => (
            <figure key={page.filename}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={page.dataUrl} alt={page.filename} />
              <figcaption>
                <span>{counted(page.itemCount, 'плашка', 'плашки', 'плашек')}</span>
                <button className="btn secondary small" onClick={() => downloadPage(page)}>
                  Скачать
                </button>
              </figcaption>
            </figure>
          ))}
          {busy && <div className="pending">собирается…</div>}
          {!pages.length && !busy && (
            <div className="empty">Коллаж ещё не собран. Страницы появятся здесь по мере рендера.</div>
          )}
        </div>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <button
          className="btn secondary small"
          onClick={() => download('fortnite-locker.csv', toCsv(collageItems))}
          disabled={!collageItems.length}
        >
          CSV
        </button>
        <button
          className="btn secondary small"
          onClick={() => download('fortnite-locker.json', toJson(locker, collageItems))}
          disabled={!collageItems.length}
        >
          JSON
        </button>
        <button
          className="btn secondary small"
          onClick={() => download('fortnite-locker.txt', toTextList(collageItems))}
          disabled={!collageItems.length}
        >
          Список текстом
        </button>
        {pages.length > 1 && (
          <button className="btn secondary small" onClick={() => pages.forEach(downloadPage)}>
            Скачать все {pages.length} {plural(pages.length, 'страницу', 'страницы', 'страниц')}
          </button>
        )}
      </div>
    </div>
  );
}

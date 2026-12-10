'use client';

import type { LockerResult } from '@/lib/fortnite/types';
import { useCallback, useEffect, useRef, useState } from 'react';

interface DeviceCode {
  userCode: string;
  deviceCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
  client: string;
}

type Phase = 'idle' | 'starting' | 'waiting' | 'reading';

class EpicNetworkError extends Error {
  constructor() {
    super('Связь с мини-приложением прервалась. Проверьте интернет и попробуйте ещё раз.');
  }
}

async function requestEpic<T>(path: string, options: RequestInit, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new EpicNetworkError();
  }
  let body: (T & { error?: string }) | null;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw new EpicNetworkError();
    body = null;
  }
  if (!body || typeof body !== 'object') {
    throw new Error(
      `Мини-приложение получило неожиданный ответ (HTTP ${response.status}). Попробуйте ещё раз.`,
    );
  }
  if (!response.ok) throw new Error(body.error ?? fallback);
  return body;
}

export function EpicConnect({ onLocker }: { onLocker: (locker: LockerResult) => void }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const activeLogin = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      activeLogin.current?.abort();
    },
    [],
  );

  const cancel = useCallback(() => {
    activeLogin.current?.abort();
    setPhase('idle');
    setCode(null);
  }, []);

  const start = useCallback(async () => {
    activeLogin.current?.abort();
    const attempt = new AbortController();
    activeLogin.current = attempt;
    const { signal } = attempt;
    setError(null);
    setReconnecting(false);
    setPhase('starting');
    setCode(null);

    let issued: DeviceCode;
    const requestCode = () => requestEpic<DeviceCode>(
      '/api/epic/device', { method: 'POST', signal }, 'Epic не выдал код',
    );
    try {
      try {
        issued = await requestCode();
      } catch (problem) {
        if (!(problem instanceof EpicNetworkError) || signal.aborted) throw problem;
        await new Promise((resolve) => setTimeout(resolve, 750));
        if (signal.aborted) return;
        issued = await requestCode();
      }

      if (!issued.userCode || !issued.deviceCode || !issued.verificationUri ||
          !issued.verificationUriComplete || !issued.client ||
          !Number.isFinite(issued.expiresIn) || issued.expiresIn <= 0 ||
          !Number.isFinite(issued.interval)) {
        throw new Error('Epic вернул неполные данные для входа. Запросите новый код.');
      }
    } catch (problem) {
      if (signal.aborted) return;
      setError(problem instanceof Error ? problem.message : 'Не удалось начать вход');
      setPhase('idle');
      return;
    }

    if (signal.aborted) return;
    setCode(issued);
    setSecondsLeft(issued.expiresIn);
    setPhase('waiting');
    const deadline = Date.now() + issued.expiresIn * 1000;
    // Epic asks for one poll every `interval` seconds and answers
    // `slow_down` if that is ignored.
    const wait = Math.max(5, issued.interval) * 1000;

    // The countdown ticks every second so the bar moves visibly; polling stays
    // on Epic's own interval.
    const ticker = setInterval(() => {
      if (!signal.aborted) setSecondsLeft(Math.max(0, Math.round((deadline - Date.now()) / 1000)));
    }, 1000);

    try {
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, deadline - Date.now())));
        if (signal.aborted || Date.now() >= deadline) break;
        // Telegram can suspend the webview while the seller is on Epic.
        if (document.visibilityState === 'hidden') continue;

        try {
          const body = await requestEpic<{
            status?: string;
            locker?: LockerResult;
          }>('/api/epic/poll', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ deviceCode: issued.deviceCode, client: issued.client }),
            signal,
          }, 'Ошибка Epic');

          if (signal.aborted) return;
          setReconnecting(false);
          if (body.status === 'pending') {
            // The seller is still signing in.
            continue;
          }
          if (body.status === 'expired') {
            setError('Код истёк. Запросите новый.');
            setPhase('idle');
            return;
          }
          if (body.status === 'ok' && body.locker) {
            // The read already happened inside that poll; this phase covers the
            // moment between the sign-in landing and the grid appearing.
            setPhase('reading');
            onLocker(body.locker);
            setPhase('idle');
            setCode(null);
            return;
          }
          throw new Error('Epic вернул неполные данные аккаунта. Запросите новый код.');
        } catch (problem) {
          if (signal.aborted) return;
          if (problem instanceof EpicNetworkError) {
            setReconnecting(true);
            continue;
          }
          setError(problem instanceof Error ? problem.message : 'Ошибка связи с Epic');
          setPhase('idle');
          return;
        }
      }

      if (!signal.aborted) {
        setError('Код истёк. Запросите новый.');
        setPhase('idle');
      }
    } finally {
      clearInterval(ticker);
    }
  }, [onLocker]);

  if (phase === 'reading') {
    return (
      <section className="card" style={{ textAlign: 'center', padding: '40px 22px' }}>
        <div className="spinner" />
        <div style={{ font: '650 16px/1.3 system-ui' }}>Вход подтверждён — читаем раздевалку</div>
        <div className="note" style={{ marginTop: 4 }}>Это занимает несколько секунд</div>
      </section>
    );
  }

  if (phase === 'waiting' && code) {
    const share = code.expiresIn > 0 ? secondsLeft / code.expiresIn : 0;
    return (
      <section className="card" style={{ paddingTop: 0 }}>
        {/* The seller stares at this screen for up to ten minutes while nothing
            of theirs happens here. The pulse says the poll is alive. */}
        <div className="polling">
          <span className="dot" />
          <span className="dot" />
          <span className="dot" />
          <span role="status">
            {reconnecting ? 'Связь прервалась. Повторяем проверку с тем же кодом…' : 'Ждём подтверждения от Epic'}
          </span>
        </div>

        <div className="device-login">
          <div>
            <div className="code-box">
              {code.userCode.split('').map((character, index) => (
                <b
                  key={`${character}-${index}`}
                  style={{ animationDelay: `${(index * 0.11).toFixed(2)}s` }}
                >
                  {character}
                </b>
              ))}
            </div>
            <div style={{ marginTop: 12 }}>
              <div className="meter">
                <i style={{ transform: `scaleX(${share.toFixed(3)})` }} />
              </div>
              <div
                className="note"
                style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}
              >
                <span>
                  Код действует ещё {Math.floor(secondsLeft / 60)}:
                  {String(secondsLeft % 60).padStart(2, '0')}
                </span>
                <button
                  onClick={cancel}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: 'var(--accent)',
                    font: '600 12px/1.4 system-ui',
                  }}
                >
                  Отмена
                </button>
              </div>
            </div>
          </div>

          <ol className="steps">
            <li>
              <a className="btn" href={code.verificationUriComplete} target="_blank" rel="noreferrer" style={{ display: 'inline-block' }}>
                Открыть Epic
              </a>
            </li>
            <li>
              Войдите в нужный аккаунт и подтвердите код. Если он не подставился, введите{' '}
              <b>{code.userCode}</b> на <a href={code.verificationUri} target="_blank" rel="noreferrer">странице активации</a>.
            </li>
            <li>Вернитесь в мини-приложение. Список предметов загрузится автоматически.</li>
          </ol>
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div style={{ maxWidth: 640 }}>
          <h2 className="section-title" style={{ margin: '0 0 8px' }}>
            Подключение аккаунта
          </h2>
          <p className="note" style={{ margin: 0 }}>
            Список предметов отдаёт только сам Epic и только владельцу аккаунта — по нику или ID
            раздевалку не посмотреть ни здесь, ни где-либо ещё. Вход происходит на сайте Epic:
            пароль сюда не попадает, а выданный токен удаляется сразу после чтения.
          </p>
        </div>
        <button className="btn" onClick={start} disabled={phase === 'starting'}>
          {phase === 'starting' ? 'Запрашиваем код…' : 'Подключить Epic'}
        </button>
      </div>

      {error && (
        <p className="error" style={{ marginBottom: 0, marginTop: 14 }}>
          {error}
        </p>
      )}
    </section>
  );
}

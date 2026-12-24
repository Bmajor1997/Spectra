/**
 * Guardian's authorization window. It shows the request Rust built for this
 * window and sends back one decision; it reads nothing else and listens to no
 * other window. Escape, closing the window or letting the time run out deny.
 */
import { useEffect, useRef, useState } from 'react';
import { countdown, RISK, type Ask } from './format';

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

function Shield({ size = 28 }: { size?: number }) {
  return (
    <svg className="g-shield" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.5 4.5 5.4v6.1c0 4.6 3.1 8.4 7.5 10 4.4-1.6 7.5-5.4 7.5-10V5.4L12 2.5Z" />
      <path className="g-shield__inner" d="M12 6.2 8 7.7v3.8c0 2.6 1.6 4.8 4 5.8 2.4-1 4-3.2 4-5.8V7.7l-4-1.5Z" />
    </svg>
  );
}

export default function Authorization() {
  const [ask, set_ask] = useState<Ask | null>(null);
  const [left, set_left] = useState(0);
  const [error, set_error] = useState<string | null>(null);
  const [sent, set_sent] = useState(false);
  const deny = useRef<HTMLButtonElement>(null);
  const deadline = useRef(0);

  useEffect(() => {
    invoke<{ ask: Ask; expiresInMs: number }>('guardian_request')
      .then((r) => {
        deadline.current = Date.now() + r.expiresInMs;
        set_left(r.expiresInMs);
        set_ask(r.ask);
      })
      .catch((e) => set_error(String(e)));
  }, []);
  useEffect(() => {
    if (!ask) return;
    // Without scrolling: a long request opens at its title and risk, not at its buttons.
    deny.current?.focus({ preventScroll: true });
    const t = window.setInterval(() => set_left(deadline.current - Date.now()), 500);
    return () => window.clearInterval(t);
  }, [ask]);

  const decide = (choice: 'deny' | 'once' | 'session') => {
    if (sent) return;
    set_sent(true);
    invoke('guardian_decide', { choice }).catch((e) => {
      set_sent(false);
      set_error(String(e));
    });
  };
  useEffect(() => {
    const on_key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') decide('deny');
    };
    window.addEventListener('keydown', on_key);
    return () => window.removeEventListener('keydown', on_key);
  });

  if (!ask)
    return (
      <main className="g-auth g-auth--empty">
        <Shield />
        <p>{error ? `This request is no longer open. ${error}` : 'Loading the request…'}</p>
      </main>
    );
  const risk = RISK[ask.risk];
  const expired = left <= 0;
  return (
    <main className="g-auth" aria-labelledby="g-title" aria-describedby="g-summary">
      <header className="g-head">
        <Shield />
        <div>
          <div className="g-eyebrow">Guardian</div>
          <h1 id="g-title">{ask.title}</h1>
        </div>
        <span className={`g-risk g-risk--${ask.risk}`}>
          <span aria-hidden="true">{risk.glyph}</span> {risk.label}
        </span>
      </header>
      <p id="g-summary" className="g-summary">
        {ask.summary}
      </p>
      <dl className="g-facts">
        <dt>Requested by</dt>
        <dd>{ask.initiator}</dd>
        <dt>Action</dt>
        <dd>{ask.action}</dd>
        <dt>Why</dt>
        <dd>{ask.why}</dd>
        {ask.resources.length > 0 && (
          <>
            <dt>Affects</dt>
            <dd>
              <ul>
                {ask.resources.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
        <dt>Runs</dt>
        <dd>{ask.execution}</dd>
        <dt>Privileges</dt>
        <dd>{ask.privileges}</dd>
      </dl>
      {ask.quote !== null && (
        <section className="g-quote" aria-label="Quoted content, untrusted">
          <div className="g-label">Quoted content · treat as untrusted</div>
          <pre>{ask.quote}</pre>
        </section>
      )}
      <div className="g-outcomes">
        <p>
          <strong>Approve once:</strong> {ask.approve}
        </p>
        {ask.session !== null && (
          <p>
            <strong>Approve for this session:</strong> {ask.session}
          </p>
        )}
        <p>
          <strong>Deny:</strong> {ask.deny}
        </p>
      </div>
      <details className="g-more">
        <summary>Technical details</summary>
        <dl>
          {ask.technical.map(([k, v], i) => (
            <div key={`${k}:${i}`}>
              <dt>{k}</dt>
              <dd className="mono">{v}</dd>
            </div>
          ))}
        </dl>
      </details>
      <details className="g-more">
        <summary>Security policy</summary>
        <p>{ask.policy}</p>
      </details>
      {error && (
        <p className="g-error" role="alert">
          {error}
        </p>
      )}
      <footer className="g-foot">
        <span className="g-expiry" aria-live="off">
          {expired ? 'Expired' : `Expires in ${countdown(left)}`}
        </span>
        <button ref={deny} className="g-btn" onClick={() => decide('deny')} disabled={sent}>
          Deny
        </button>
        {ask.session !== null && (
          <button className="g-btn" onClick={() => decide('session')} disabled={sent || expired}>
            Approve for this session
          </button>
        )}
        <button className="g-btn g-btn--approve" onClick={() => decide('once')} disabled={sent || expired}>
          Approve once
        </button>
      </footer>
    </main>
  );
}

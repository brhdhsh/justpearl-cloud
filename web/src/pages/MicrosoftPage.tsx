import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errorMessage, type Edition, type FlowStatus, type StartedFlow } from '../api';
import { errorTitle, formatDateTime, formatDuration, useNow } from '../format';
import { Badge, Card, CardHeader, CopyButton, Icon, Meter, Spinner, useToast } from '../ui';
import type { PageProps } from './pageProps';

const EDITION_INFO: Record<Edition, { name: string; tagline: string; checks: string[]; tone: 'blue' | 'violet' }> = {
  java: {
    name: 'Minecraft: Java Edition',
    tagline: 'Verify game ownership, read your Java profile and keep a refreshable session.',
    checks: ['Xbox Live + XSTS authorization', 'Java Edition entitlement (mcstore)', 'Java profile UUID and username', 'Encrypted access + refresh tokens'],
    tone: 'blue',
  },
  bedrock: {
    name: 'Minecraft: Bedrock Edition',
    tagline: 'Authorize through Xbox Live and identify your Bedrock gamertag and XUID.',
    checks: ['Xbox Live + XSTS authorization', 'Bedrock authentication chain check', 'Bedrock gamertag and XUID', 'Encrypted refresh token + chain'],
    tone: 'violet',
  },
};

export function MicrosoftPage({ params, navigate, onUnauthorized }: PageProps) {
  const toast = useToast();
  const [flow, setFlow] = useState<StartedFlow | null>(null);
  const [status, setStatus] = useState<FlowStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startingEdition, setStartingEdition] = useState<Edition | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [deadlineSpan, setDeadlineSpan] = useState<number>(1);
  // Account being re-authenticated. Cleared once a flow completes so the next click adds a new account.
  const [reauthAccountId, setReauthAccountId] = useState<string | undefined>(params.accountId || undefined);
  const startedRef = useRef(false);
  const now = useNow(500);

  const start = useCallback(
    async (edition: Edition, accountId?: string) => {
      setError(null);
      setStatus(null);
      setFlow(null);
      setDeadline(null);
      setStartingEdition(edition);
      try {
        const res = await api<StartedFlow>('/api/auth/device/start', {
          method: 'POST',
          body: { edition, purpose: accountId ? 'reauth' : 'add', ...(accountId ? { accountId } : {}) },
        });
        setFlow(res);
        const span = Math.max(1, res.expiresInSeconds * 1000);
        setDeadlineSpan(span);
        setDeadline(Date.now() + span);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(errorMessage(err));
      } finally {
        setStartingEdition(null);
      }
    },
    [onUnauthorized],
  );

  useEffect(() => {
    if (startedRef.current) return;
    const ed = params.edition;
    if (params.start === '1' && (ed === 'java' || ed === 'bedrock')) {
      startedRef.current = true;
      void start(ed, params.accountId || undefined);
    }
  }, [params, start]);

  // Poll the backend while a flow is pending. The backend respects Microsoft's polling interval.
  useEffect(() => {
    if (!flow) return;
    if (status && status.status !== 'pending') return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const res = await api<FlowStatus>(`/api/auth/device/status?flowId=${encodeURIComponent(flow.flowId)}`);
        if (cancelled) return;
        setStatus(res);
        if (res.status === 'pending') {
          timer = window.setTimeout(() => void tick(), Math.max(1, res.retryAfterSeconds ?? flow.intervalSeconds) * 1000);
        } else if (res.status === 'complete') {
          setReauthAccountId(undefined);
          toast(`${res.account?.profileName ?? 'Your account'} is verified and saved.`, 'success');
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(errorMessage(err));
        timer = window.setTimeout(() => void tick(), Math.max(3, flow.intervalSeconds) * 1000);
      }
    };
    timer = window.setTimeout(() => void tick(), Math.max(1, flow.intervalSeconds) * 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [flow, status, onUnauthorized, toast]);

  const cancel = () => {
    setFlow(null);
    setStatus(null);
    setDeadline(null);
    setError(null);
  };

  const remainingMs = deadline ? Math.max(0, deadline - now) : 0;
  const codeExpired = Boolean(flow && deadline && remainingMs <= 0 && (!status || status.status === 'pending'));
  const pending = Boolean(flow && (!status || status.status === 'pending') && !codeExpired);
  const complete = status?.status === 'complete';
  const failed = status?.status === 'error' || status?.status === 'expired' || Boolean(error && !flow);
  const failedEdition: Edition = flow?.edition ?? (params.edition === 'bedrock' ? 'bedrock' : 'java');

  return (
    <div className="stack">
      {failed && !complete && (
        <Card tone="danger" className="result-card">
          <div className="result-icon error"><Icon name="alert" size={26} /></div>
          <div className="result-copy">
            <span className="eyebrow">Sign-in did not finish</span>
            <h2>{status?.errorCode ? errorTitle(status.errorCode) : 'Could not start Microsoft sign-in'}</h2>
            <p>{status?.errorMessage ?? error}</p>
            {status?.errorCode && <div className="code-tag">Error code: {status.errorCode}</div>}
          </div>
          <div className="result-actions">
            <button type="button" className="btn btn-primary" onClick={() => void start(failedEdition, reauthAccountId)} disabled={startingEdition !== null}>
              {startingEdition ? <Spinner /> : <Icon name="refresh" size={16} />} Start a new sign-in
            </button>
            <button type="button" className="btn" onClick={() => navigate('#/accounts')}>Back to accounts</button>
          </div>
        </Card>
      )}

      {complete && status?.account && (
        <Card tone="accent" className="result-card success">
          <div className="result-icon success"><Icon name="check" size={26} /></div>
          <div className="result-copy">
            <span className="eyebrow">Verified with Xbox Live and Minecraft</span>
            <h2>{status.account.profileName ?? 'Account'} is linked</h2>
            <p>
              {status.account.edition === 'java' ? 'Java Edition' : 'Bedrock Edition'} account saved for {status.account.gamertag ?? 'your Xbox profile'}. {status.account.entitlementDetail}.
            </p>
            <div className="result-meta">
              <span><strong>Profile ID</strong> <code>{status.account.profileId ?? '—'}</code></span>
              <span><strong>Token expires</strong> {formatDateTime(status.account.tokenExpiresAt)}</span>
            </div>
          </div>
          <div className="result-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('#/accounts')}>Go to Accounts</button>
            <button type="button" className="btn" onClick={() => navigate('#/pairing')}>Pair a device</button>
            <button type="button" className="btn btn-ghost" onClick={cancel}>Add another account</button>
          </div>
        </Card>
      )}

      {flow && pending && (
        <Card tone="accent" className="flow-card">
          <div className="flow-head">
            <div>
              <span className="eyebrow">{flow.purpose === 'reauth' ? 'Re-authenticating account' : 'Sign in with Microsoft'}</span>
              <h2>{EDITION_INFO[flow.edition].name}</h2>
            </div>
            <div className="flow-head-right">
              <Badge tone={flow.edition === 'java' ? 'blue' : 'violet'} dot>{flow.edition === 'java' ? 'Java' : 'Bedrock'}</Badge>
              <button type="button" className="btn btn-sm btn-ghost" onClick={cancel}>Cancel</button>
            </div>
          </div>
          <div className="flow-body">
            <div className="code-panel">
              <span className="code-label">Enter this code on Microsoft's sign-in page</span>
              <div className="code-display" data-testid="device-code">{flow.userCode}</div>
              <div className="code-actions">
                <CopyButton value={flow.userCode} label="Copy code" />
                <a className="btn btn-primary btn-sm" href={flow.verificationUri} target="_blank" rel="noopener noreferrer">
                  <Icon name="external" size={15} /> Open Microsoft sign-in page
                </a>
              </div>
              <div className="code-progress">
                <Meter value={remainingMs} max={deadlineSpan} tone={remainingMs < 60_000 ? 'warn' : 'good'} />
                <div className="code-meta">
                  <span><Icon name="clock" size={13} /> Code expires in {formatDuration(remainingMs)}</span>
                  <span>{flow.verificationUri.replace(/^https?:\/\//, '')}</span>
                </div>
              </div>
            </div>
            <div className="flow-steps">
              <h3>Finish the sign-in</h3>
              <ol className="steps">
                <li><span className="step-n">1</span><div><strong>Open the Microsoft page</strong><span>It opens in a new tab. The address is {flow.verificationUri}.</span></div></li>
                <li><span className="step-n">2</span><div><strong>Enter the code {flow.userCode}</strong><span>Microsoft may ask you to pick the account that owns Minecraft.</span></div></li>
                <li><span className="step-n">3</span><div><strong>Approve the sign-in</strong><span>JustPearl Cloud never sees your Microsoft password.</span></div></li>
                <li><span className="step-n">4</span><div><strong>Wait for verification</strong><span>We then check Xbox Live, XSTS, {flow.edition === 'java' ? 'your Java entitlement and profile' : 'the Bedrock authentication chain and your XUID'}.</span></div></li>
              </ol>
              <div className="waiting-line"><Spinner /> Waiting for Microsoft… this page updates automatically every {flow.intervalSeconds} seconds.</div>
            </div>
          </div>
        </Card>
      )}

      {codeExpired && flow && (
        <Card tone="danger" className="result-card">
          <div className="result-icon error"><Icon name="clock" size={26} /></div>
          <div className="result-copy">
            <span className="eyebrow">Code expired</span>
            <h2>This sign-in code is no longer valid</h2>
            <p>Microsoft device codes last {Math.round(deadlineSpan / 60000)} minutes. Start a new sign-in to get a fresh code.</p>
          </div>
          <div className="result-actions">
            <button type="button" className="btn btn-primary" onClick={() => void start(flow.edition, flow.purpose === 'reauth' ? params.accountId || undefined : undefined)}>
              <Icon name="refresh" size={16} /> New code
            </button>
            <button type="button" className="btn" onClick={cancel}>Dismiss</button>
          </div>
        </Card>
      )}

      <div className="grid cols-2">
        {(Object.keys(EDITION_INFO) as Edition[]).map((edition) => {
          const info = EDITION_INFO[edition];
          return (
            <Card key={edition} className={flow?.edition === edition && pending ? 'edition-card dimmed' : 'edition-card'}>
              <div className="edition-head">
                <span className={edition === 'java' ? 'edition-avatar java big' : 'edition-avatar bedrock big'}>{edition === 'java' ? 'J' : 'B'}</span>
                <div>
                  <h2 className="card-title">{info.name}</h2>
                  <p className="card-sub">{info.tagline}</p>
                </div>
              </div>
              <ul className="tick-list">
                {info.checks.map((c) => (
                  <li key={c}><Icon name="check" size={15} /> {c}</li>
                ))}
              </ul>
              <button
                type="button"
                className="btn btn-primary btn-lg btn-block"
                onClick={() => void start(edition, reauthAccountId && params.edition === edition ? reauthAccountId : undefined)}
                disabled={startingEdition !== null || pending}
              >
                {startingEdition === edition ? <Spinner /> : <Icon name="microsoft" size={17} />}
                Sign in with Microsoft
              </button>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader title="What happens after you approve" sub="Device-code sign-in is only the first step. A Minecraft account is saved only after the full chain succeeds." />
        <div className="grid cols-4 chain-grid">
          <div className="chain-step">
            <span className="chain-n">01</span>
            <h4>Microsoft sign-in</h4>
            <p>You approve a one-time code on Microsoft's official page. The server receives an OAuth token pair.</p>
          </div>
          <div className="chain-step">
            <span className="chain-n">02</span>
            <h4>Xbox Live + XSTS</h4>
            <p>The Microsoft token is exchanged for an Xbox Live user token and an XSTS token for the right relying party. Parental, region and ban errors are shown as they are.</p>
          </div>
          <div className="chain-step">
            <span className="chain-n">03</span>
            <h4>Minecraft check</h4>
            <p>Java: entitlement from the Minecraft store and Java profile. Bedrock: authentication with the multiplayer service and profile data from the token chain.</p>
          </div>
          <div className="chain-step">
            <span className="chain-n">04</span>
            <h4>Encrypted storage</h4>
            <p>Tokens are encrypted with AES-256-GCM. The browser only ever receives safe account metadata.</p>
          </div>
        </div>
      </Card>
    </div>
  );
}

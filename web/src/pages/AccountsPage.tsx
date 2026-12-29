import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage, type Account, type AccountsResponse } from '../api';
import { formatDateTime, timeAgo } from '../format';
import { Badge, Card, CardHeader, ConfirmButton, CopyButton, EmptyState, Icon, Spinner, useToast } from '../ui';
import { AccountStatusBadge } from './DashboardPage';
import type { PageProps } from './pageProps';

function EditionMark({ edition }: { edition: 'java' | 'bedrock' }) {
  return (
    <span className={edition === 'java' ? 'edition-avatar java' : 'edition-avatar bedrock'} aria-hidden>
      {edition === 'java' ? 'J' : 'B'}
    </span>
  );
}

export function AccountsPage({ navigate, onUnauthorized }: PageProps) {
  const toast = useToast();
  const [data, setData] = useState<AccountsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<AccountsResponse>('/api/accounts');
      setData(res);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async (account: Account) => {
    setBusyId(account.id);
    try {
      const res = await api<{ account: Account; refreshed: boolean; error?: { code: string; message: string } }>(`/api/accounts/${account.id}/refresh`, { method: 'POST' });
      setData((prev) => (prev ? { ...prev, accounts: prev.accounts.map((a) => (a.id === res.account.id ? res.account : a)) } : prev));
      if (res.refreshed) toast(`Refreshed ${res.account.profileName ?? 'account'}. Microsoft, Xbox Live and Minecraft checks passed.`, 'success');
      else toast(res.error?.message ?? 'Token refresh failed. Re-authenticate this account.', 'error');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (account: Account) => {
    try {
      await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
      toast(`Removed ${account.profileName ?? 'account'} and deleted its encrypted tokens.`, 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  if (loading) return <Spinner label="Loading accounts…" />;

  const accounts = data?.accounts ?? [];

  return (
    <div className="stack">
      {error && <div className="form-error" role="alert">{error}</div>}

      <Card className="toolbar-card">
        <div className="toolbar">
          <div className="toolbar-chips">
            <Badge tone="gray">Total {data?.summary.total ?? 0}</Badge>
            <Badge tone="green" dot>Active {data?.summary.active ?? 0}</Badge>
            <Badge tone="blue">Java {data?.summary.java ?? 0}</Badge>
            <Badge tone="violet">Bedrock {data?.summary.bedrock ?? 0}</Badge>
            {(data?.summary.needsAttention ?? 0) > 0 && <Badge tone="amber" dot>Needs attention {data?.summary.needsAttention}</Badge>}
          </div>
          <div className="toolbar-actions">
            <button type="button" className="btn btn-sm" onClick={() => navigate('#/microsoft?edition=java&start=1')}>
              <span className="mini-j">J</span> Add Java account
            </button>
            <button type="button" className="btn btn-sm" onClick={() => navigate('#/microsoft?edition=bedrock&start=1')}>
              <span className="mini-b">B</span> Add Bedrock account
            </button>
          </div>
        </div>
      </Card>

      {accounts.length === 0 ? (
        <Card>
          <EmptyState
            icon="accounts"
            title="No Minecraft accounts linked yet"
            text="Adding an account starts Microsoft's device-code sign-in. JustPearl Cloud then checks Xbox Live, your Minecraft entitlement and your profile before anything is saved."
            action={
              <button type="button" className="btn btn-primary" onClick={() => navigate('#/microsoft')}>
                <Icon name="microsoft" size={16} /> Sign in with Microsoft
              </button>
            }
          />
        </Card>
      ) : (
        <div className="account-grid">
          {accounts.map((a) => (
            <Card key={a.id} className="account-card">
              <div className="account-head">
                <div className="item-main">
                  <EditionMark edition={a.edition} />
                  <div>
                    <div className="account-name">{a.profileName ?? 'Unnamed profile'}</div>
                    <div className="item-sub">{a.edition === 'java' ? 'Minecraft: Java Edition' : 'Minecraft: Bedrock Edition'}</div>
                  </div>
                </div>
                <AccountStatusBadge status={a.authStatus} />
              </div>

              <dl className="detail-grid">
                <div>
                  <dt>{a.edition === 'java' ? 'Java profile UUID' : 'Bedrock XUID'}</dt>
                  <dd className="mono">{a.edition === 'java' ? a.profileId : a.xuid ?? a.profileId ?? '—'}</dd>
                </div>
                <div>
                  <dt>Xbox gamertag</dt>
                  <dd>{a.gamertag ?? '—'}</dd>
                </div>
                <div>
                  <dt>Microsoft account</dt>
                  <dd>{a.msEmail ?? 'Signed in with Microsoft'}</dd>
                </div>
                <div>
                  <dt>Minecraft entitlement</dt>
                  <dd>
                    {a.entitlementVerified ? (
                      <span className="inline-ok"><Icon name="check" size={14} /> Verified</span>
                    ) : (
                      <span className="inline-warn">Not verified</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Session token expires</dt>
                  <dd>
                    {a.tokenExpiresAt ? (
                      <>
                        {formatDateTime(a.tokenExpiresAt)} <span className="muted">({timeAgo(a.tokenExpiresAt)})</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Last verified with Minecraft</dt>
                  <dd>{a.lastVerifiedAt ? `${timeAgo(a.lastVerifiedAt)} · ${formatDateTime(a.lastVerifiedAt)}` : '—'}</dd>
                </div>
              </dl>

              <div className="entitlement-line">
                <Icon name="shield" size={15} /> <span>{a.entitlementDetail ?? 'Entitlement was not verified.'}</span>
              </div>

              {a.lastError && (
                <div className="form-error account-error" role="alert">
                  <strong>Last error:</strong> {a.lastError}
                </div>
              )}

              <div className="account-foot">
                <div className="item-actions">
                  <button type="button" className="btn btn-sm" onClick={() => void refresh(a)} disabled={busyId === a.id}>
                    {busyId === a.id ? <Spinner /> : <Icon name="refresh" size={15} />} Refresh token
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => navigate(`#/microsoft?edition=${a.edition}&start=1&accountId=${a.id}`)}>
                    <Icon name="key" size={15} /> Re-authenticate
                  </button>
                  <ConfirmButton
                    danger
                    title="Remove this account?"
                    confirmLabel="Remove account"
                    message={<p>This deletes <strong>{a.profileName ?? 'this account'}</strong> and its encrypted Microsoft and Minecraft tokens from JustPearl Cloud. You can add it again with Microsoft sign-in.</p>}
                    onConfirm={() => remove(a)}
                  >
                    <Icon name="trash" size={15} /> Remove
                  </ConfirmButton>
                </div>
                {a.profileId && <CopyButton value={a.profileId} label="Copy ID" />}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader title="How account isolation works" sub="Each saved account keeps its own encrypted session." />
        <ul className="tick-list">
          <li><Icon name="check" size={15} /> One Microsoft sign-in creates or updates exactly one Java or Bedrock account record for your user.</li>
          <li><Icon name="check" size={15} /> Signing in with a different Microsoft account creates a separate record. It never overwrites another profile.</li>
          <li><Icon name="check" size={15} /> Re-authenticating requires the same Microsoft account or Minecraft profile; a mismatch is rejected with <code>ACCOUNT_MISMATCH</code>.</li>
          <li><Icon name="check" size={15} /> Access tokens, refresh tokens, XSTS tokens and Bedrock chains are encrypted with AES-256-GCM and never returned by the API.</li>
        </ul>
      </Card>
    </div>
  );
}

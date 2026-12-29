import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ToastProvider } from './ui';

type Handler = (init?: RequestInit) => { status?: number; body: unknown };

function mockApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const handler = routes[`${method} ${path}`] ?? routes[path];
    if (!handler) {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: `No mock for ${method} ${path}` } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    const result = handler(init);
    return new Response(JSON.stringify(result.body), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderApp() {
  return render(
    <ToastProvider>
      <App />
    </ToastProvider>,
  );
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('JustPearl Cloud website', () => {
  it('shows the sign-in page when there is no session', async () => {
    mockApi({
      'GET /api/auth/me': () => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } } }),
      'GET /api/health': () => ({ body: { status: 'ok', service: 'justpearl-cloud', version: '1.0.0', time: new Date().toISOString(), uptimeSeconds: 5, checks: { database: 'ok', microsoftAuth: 'configured', websocket: { onlineDevices: 0, sockets: 0 }, adminAccess: 'disabled' }, hosting: { platform: 'local', environment: 'test', sleeping: false, note: 'test' }, features: {} } }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByText(/One cloud for every/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Create account' })).toBeInTheDocument();
    expect(screen.getByText(/never asks for your Microsoft password/i)).toBeInTheDocument();
  });

  it('registers a new user and shows the dashboard sections', async () => {
    const user = { id: 'u1', email: 'alex@example.com', displayName: 'Alex', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    let registered = false;
    const fetchMock = mockApi({
      'GET /api/auth/me': () => (registered ? { body: { user } } : { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } } }),
      'POST /api/auth/register': () => {
        registered = true;
        return { status: 201, body: { user } };
      },
      'GET /api/health': () => ({ body: { status: 'ok', service: 'justpearl-cloud', version: '1.0.0', time: new Date().toISOString(), uptimeSeconds: 42, checks: { database: 'ok', microsoftAuth: 'configured', websocket: { onlineDevices: 0, sockets: 0 }, adminAccess: 'disabled' }, hosting: { platform: 'local', environment: 'test', sleeping: false, note: 'test' }, features: {} } }),
      'GET /api/accounts': () => ({ body: { accounts: [], summary: { total: 0, java: 0, bedrock: 0, active: 0, needsAttention: 0 } } }),
      'GET /api/connections': () => ({ body: { connections: [], summary: { total: 0, online: 0, offline: 0, revoked: 0, expired: 0 }, events: [] } }),
      'GET /api/auth/events': () => ({ body: { events: [] } }),
    });
    renderApp();
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.click(screen.getByRole('tab', { name: 'Create account' }));
    fireEvent.change(screen.getByPlaceholderText('Alex'), { target: { value: 'Alex' } });
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'alex@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('At least 8 characters'), { target: { value: 'supersecret1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: /Welcome back, Alex/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Microsoft Auth/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connection Status/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Admin Dashboard/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Documentation/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Backend online')).toBeInTheDocument());
    const registerCall = fetchMock.mock.calls.find(([input]) => String(input) === '/api/auth/register');
    expect(registerCall).toBeTruthy();
    expect(JSON.parse(String(registerCall?.[1]?.body))).toEqual({ email: 'alex@example.com', password: 'supersecret1', displayName: 'Alex' });
  });

  it('lets a user start a Microsoft device-code sign-in and shows the code and link', async () => {
    const user = { id: 'u1', email: 'alex@example.com', displayName: 'Alex', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    let polls = 0;
    mockApi({
      'GET /api/auth/me': () => ({ body: { user } }),
      'GET /api/health': () => ({ body: { status: 'ok', service: 'justpearl-cloud', version: '1.0.0', time: new Date().toISOString(), uptimeSeconds: 42, checks: { database: 'ok', microsoftAuth: 'configured', websocket: { onlineDevices: 0, sockets: 0 }, adminAccess: 'disabled' }, hosting: { platform: 'local', environment: 'test', sleeping: false, note: 'test' }, features: {} } }),
      'POST /api/auth/device/start': () => ({
        status: 201,
        body: { flowId: 'flow-12345678', edition: 'java', purpose: 'add', userCode: 'ABCD1234', verificationUri: 'https://www.microsoft.com/link', expiresInSeconds: 900, intervalSeconds: 0.05, message: 'Go to link' },
      }),
      'GET /api/auth/device/status': () => {
        polls += 1;
        if (polls === 1) return { body: { flowId: 'flow-12345678', edition: 'java', purpose: 'add', status: 'pending', retryAfterSeconds: 0.05 } };
        return {
          body: {
            flowId: 'flow-12345678', edition: 'java', purpose: 'add', status: 'complete',
            account: {
              id: 'a1', edition: 'java', profileName: 'AlexMC', profileId: '11111111-2222-3333-4444-555555555555', gamertag: 'AlexXbox', xuid: '2535', msAccountId: 'ms-1', msEmail: 'alex@example.com',
              entitlementVerified: true, entitlementDetail: 'Java Edition entitlement verified (product_game)', authStatus: 'active', storedAuthStatus: 'active', tokenExpiresAt: new Date(Date.now() + 86400000).toISOString(), tokenExpired: false, reauthRequired: false, lastError: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastVerifiedAt: new Date().toISOString(),
            },
          },
        };
      },
    });
    window.location.hash = '#/microsoft';
    renderApp();
    const buttons = await screen.findAllByRole('button', { name: /Sign in with Microsoft/ });
    expect(buttons.length).toBe(2);
    fireEvent.click(buttons[0]);
    expect(await screen.findByTestId('device-code')).toHaveTextContent('ABCD1234');
    expect(screen.getByRole('link', { name: /Open Microsoft sign-in page/ })).toHaveAttribute('href', 'https://www.microsoft.com/link');
    expect(await screen.findByRole('heading', { name: 'AlexMC is linked' }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText(/Java Edition entitlement verified/)).toBeInTheDocument();
    expect(polls).toBeGreaterThanOrEqual(1);
  });
});

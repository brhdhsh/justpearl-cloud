import { Router } from 'express';
import { z } from 'zod';
import { all, get, run } from '../db.js';
import { beginMicrosoftFlow, publicAccount, refreshAccountTokens, type AppContext } from '../flows.js';
import { ApiError, asyncRoute, clientIp, createRateLimiter, parseBody } from '../http.js';
import { audit, requireUser } from '../security.js';
import type { AccountRow } from '../types.js';
import { toApiError } from './util.js';

const createSchema = z.object({ edition: z.enum(['java', 'bedrock']) });

function ownedAccount(ctx: AppContext, userId: string, id: string): AccountRow {
  const row = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', id, userId);
  if (!row) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
  return row;
}

export function accountsRouter(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  const requireAuth = requireUser(db);
  const refreshLimit = createRateLimiter({ name: 'account-refresh', windowMs: 5 * 60_000, max: 20 });
  const startLimit = createRateLimiter({ name: 'account-start', windowMs: 10 * 60_000, max: 30 });

  router.get('/', requireAuth, (req, res) => {
    const rows = all<AccountRow>(db, 'SELECT * FROM accounts WHERE user_id = ? ORDER BY created_at ASC', req.auth!.user!.id);
    const now = Date.now();
    res.json({
      accounts: rows.map((r) => publicAccount(r, now)),
      summary: {
        total: rows.length,
        java: rows.filter((r) => r.edition === 'java').length,
        bedrock: rows.filter((r) => r.edition === 'bedrock').length,
        active: rows.map((r) => publicAccount(r, now)).filter((a) => a.authStatus === 'active').length,
        needsAttention: rows.map((r) => publicAccount(r, now)).filter((a) => a.authStatus !== 'active').length,
      },
    });
  });

  // Adding an account always goes through Microsoft sign-in: this starts a device-code flow.
  router.post(
    '/',
    requireAuth,
    startLimit,
    asyncRoute(async (req, res) => {
      const body = parseBody(createSchema, req);
      try {
        const flow = await beginMicrosoftFlow(ctx, req.auth!.user!, { edition: body.edition, purpose: 'add' }, clientIp(req));
        res.status(201).json(flow);
      } catch (err) {
        throw toApiError(ctx, err);
      }
    }),
  );

  router.get('/:id', requireAuth, (req, res) => {
    const row = ownedAccount(ctx, req.auth!.user!.id, String(req.params.id));
    res.json({ account: publicAccount(row) });
  });

  router.post(
    '/:id/refresh',
    requireAuth,
    refreshLimit,
    asyncRoute(async (req, res) => {
      const row = ownedAccount(ctx, req.auth!.user!.id, String(req.params.id));
      const result = await refreshAccountTokens(ctx, row, clientIp(req));
      res.json(result);
    }),
  );

  router.delete('/:id', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const row = ownedAccount(ctx, user.id, String(req.params.id));
    run(db, 'DELETE FROM accounts WHERE id = ? AND user_id = ?', row.id, user.id);
    audit(db, { actorType: 'user', actorId: user.id, action: 'account.removed', targetType: 'account', targetId: row.id, ip: clientIp(req), detail: `${row.edition}:${row.profile_name ?? ''}` });
    res.json({ ok: true });
  });

  return router;
}

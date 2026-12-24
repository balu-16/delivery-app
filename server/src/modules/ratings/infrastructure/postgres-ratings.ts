import { sql } from 'kysely';
import { uuidV7 } from '../../../common/ids/ids.js';
import { lockActiveAccount } from '../../identity/contracts/account-lock.js';
import {
  databaseTimeAfterLock,
  transactionWithRetry,
  type Database,
  type TransactionContext,
} from '../../../platform/database/database.js';
import type { AppConfig } from '../../app-config/contracts/config.js';
import type { ProductReview, Ratings, RatingTarget } from '../contracts/ratings.js';
function text(input?: string): string | null {
  if (input === undefined) return null;
  const value = input.trim();
  if (value.length > 1000) throw new Error('INVALID_INPUT');
  return value
    .split('')
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : character;
    })
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function valid(stars: number): void {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new Error('INVALID_INPUT');
}
export class PostgresRatings implements Ratings {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig,
  ) {}
  private async low(
    tx: TransactionContext,
    id: string,
    owner: string,
    order: string,
    stars: number,
  ): Promise<void> {
    const threshold = await this.config.get('lowRatingThreshold', tx);
    if (stars > threshold) return;
    const first = await this.config.get('supportFirstResponseSlaHours', tx),
      resolution = await this.config.get('supportResolutionSlaHours', tx);
    await sql`INSERT INTO support_tickets(id,owner_id,order_id,category,status,incident_key,first_response_due_at,resolution_due_at) VALUES(${uuidV7()}::uuid,${owner}::uuid,${order}::uuid,'LOW_RATING','OPEN',${`rating:${id}`},clock_timestamp()+${first}*interval '1 hour',clock_timestamp()+${resolution}*interval '1 hour') ON CONFLICT (incident_key) DO NOTHING`.execute(
      tx,
    );
  }
  /** Shared insert core for create() and createForProduct(): sanitisation
   *  and the low-rating ticket live here exactly once. */
  private async insertRating(
    tx: TransactionContext,
    args: {
      userId: string;
      orderId: string;
      targetType: RatingTarget;
      targetId: string;
      stars: number;
      comment: string | null;
      now: Date;
      deadline: number;
      editHours: number;
    },
  ): Promise<string> {
    const id = uuidV7();
    const inserted = await sql<{
      id: string;
    }>`INSERT INTO ratings(id,order_id,rater_id,target_type,target_id,stars,comment,edit_until) VALUES(${id}::uuid,${args.orderId}::uuid,${args.userId}::uuid,${args.targetType},${args.targetId}::uuid,${args.stars},${args.comment},${new Date(Math.min(args.deadline, args.now.getTime() + args.editHours * 3600000)).toISOString()}::timestamptz) ON CONFLICT(order_id,rater_id,target_type,target_id) DO NOTHING RETURNING id`.execute(
      tx,
    );
    if (!inserted.rows.length) throw new Error('RATING_EXISTS');
    await this.low(tx, id, args.userId, args.orderId, args.stars);
    return id;
  }
  async create(
    userId: string,
    orderId: string,
    input: { targetType: RatingTarget; targetId: string; stars: number; comment?: string },
  ): Promise<string> {
    valid(input.stars);
    const comment = text(input.comment);
    if (!['ORDER', 'RIDER', 'PRODUCT'].includes(input.targetType)) throw new Error('INVALID_INPUT');
    return transactionWithRetry(this.db, async (tx) => {
      await lockActiveAccount(userId, tx);
      const order = await sql<{
        status: string;
        delivered_at: Date | null;
      }>`SELECT status,delivered_at FROM orders WHERE id=${orderId}::uuid AND user_id=${userId}::uuid FOR UPDATE`.execute(
        tx,
      );
      if (!order.rows[0] || order.rows[0].status !== 'DELIVERED' || !order.rows[0].delivered_at)
        throw new Error('RATING_NOT_ALLOWED');
      const now = await databaseTimeAfterLock(tx),
        window = await this.config.get('ratingWindowHours', tx),
        edit = await this.config.get('ratingEditHours', tx);
      const deadline = order.rows[0].delivered_at.getTime() + window * 3600000;
      if (now.getTime() > deadline) throw new Error('RATING_WINDOW_EXPIRED');
      if (input.targetType === 'ORDER' && input.targetId !== orderId)
        throw new Error('RATING_TARGET_INVALID');
      if (input.targetType === 'PRODUCT') {
        const item =
          await sql`SELECT id FROM order_items WHERE order_id=${orderId}::uuid AND variant_id=${input.targetId}::uuid AND fulfilled_qty>0`.execute(
            tx,
          );
        if (!item.rows.length) throw new Error('RATING_TARGET_INVALID');
      }
      if (input.targetType === 'RIDER') {
        const rider =
          await sql`SELECT id FROM rider_earnings WHERE order_id=${orderId}::uuid AND rider_id=${input.targetId}::uuid`.execute(
            tx,
          );
        if (!rider.rows.length) throw new Error('RATING_TARGET_INVALID');
      }
      return this.insertRating(tx, {
        userId,
        orderId,
        targetType: input.targetType,
        targetId: input.targetId,
        stars: input.stars,
        comment,
        now,
        deadline,
        editHours: edit,
      });
    });
  }
  async createForProduct(
    userId: string,
    variantId: string,
    input: { stars: number; comment?: string },
  ): Promise<string> {
    valid(input.stars);
    const comment = text(input.comment);
    return transactionWithRetry(this.db, async (tx) => {
      await lockActiveAccount(userId, tx);
      // Already rated this variant on ANY order -> reject (client shows theirs).
      const existing =
        await sql`SELECT id FROM ratings WHERE rater_id=${userId}::uuid AND target_type='PRODUCT' AND target_id=${variantId}::uuid LIMIT 1`.execute(
          tx,
        );
      if (existing.rows.length) throw new Error('RATING_EXISTS');
      const now = await databaseTimeAfterLock(tx),
        window = await this.config.get('ratingWindowHours', tx),
        edit = await this.config.get('ratingEditHours', tx);
      const candidates = await sql<{
        id: string;
        delivered_at: Date;
      }>`SELECT o.id,o.delivered_at FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE o.user_id=${userId}::uuid AND o.status='DELIVERED' AND o.delivered_at IS NOT NULL AND oi.variant_id=${variantId}::uuid AND oi.fulfilled_qty>0 ORDER BY o.delivered_at DESC LIMIT 20`.execute(
        tx,
      );
      if (!candidates.rows.length) throw new Error('RATING_NOT_ALLOWED');
      const eligible = candidates.rows.find(
        (row) => now.getTime() <= row.delivered_at.getTime() + window * 3600000,
      );
      if (!eligible) throw new Error('RATING_WINDOW_EXPIRED');
      const locked = await sql<{
        status: string;
        delivered_at: Date | null;
      }>`SELECT status,delivered_at FROM orders WHERE id=${eligible.id}::uuid AND user_id=${userId}::uuid FOR UPDATE`.execute(
        tx,
      );
      if (!locked.rows[0] || locked.rows[0].status !== 'DELIVERED' || !locked.rows[0].delivered_at)
        throw new Error('RATING_NOT_ALLOWED');
      const deadline = locked.rows[0].delivered_at.getTime() + window * 3600000;
      if (now.getTime() > deadline) throw new Error('RATING_WINDOW_EXPIRED');
      return this.insertRating(tx, {
        userId,
        orderId: eligible.id,
        targetType: 'PRODUCT',
        targetId: variantId,
        stars: input.stars,
        comment,
        now,
        deadline,
        editHours: edit,
      });
    });
  }
  async edit(
    userId: string,
    orderId: string,
    ratingId: string,
    input: { stars: number; comment?: string },
  ): Promise<void> {
    valid(input.stars);
    const comment = text(input.comment);
    await transactionWithRetry(this.db, async (tx) => {
      await lockActiveAccount(userId, tx);
      const row = await sql<{
        edit_until: Date;
      }>`SELECT edit_until FROM ratings WHERE id=${ratingId}::uuid AND order_id=${orderId}::uuid AND rater_id=${userId}::uuid FOR UPDATE`.execute(
        tx,
      );
      if (!row.rows[0]) throw new Error('RESOURCE_NOT_FOUND');
      const now = await databaseTimeAfterLock(tx);
      if (now > row.rows[0].edit_until) throw new Error('RATING_WINDOW_EXPIRED');
      await sql`UPDATE ratings SET stars=${input.stars},comment=${comment},updated_at=clock_timestamp() WHERE id=${ratingId}::uuid`.execute(
        tx,
      );
      await this.low(tx, ratingId, userId, orderId, input.stars);
    });
  }
  async moderate(
    actorId: string,
    ratingId: string,
    hidden: boolean,
    reason: string,
  ): Promise<void> {
    if (typeof hidden !== 'boolean' || !reason.trim() || reason.length > 300)
      throw new Error('INVALID_INPUT');
    await transactionWithRetry(this.db, async (tx) => {
      const actor =
        await sql`SELECT u.id FROM users u JOIN user_roles r ON r.user_id=u.id WHERE u.id=${actorId}::uuid AND u.pool='WORKFORCE' AND u.status='ACTIVE' AND r.role IN ('SUPPORT_AGENT','SUPER_ADMIN') FOR SHARE OF u,r`.execute(
          tx,
        );
      if (!actor.rows.length) throw new Error('FORBIDDEN');
      const result =
        await sql`UPDATE ratings SET hidden=${hidden},updated_at=clock_timestamp() WHERE id=${ratingId}::uuid RETURNING id`.execute(
          tx,
        );
      if (!result.rows.length) throw new Error('RESOURCE_NOT_FOUND');
      await sql`INSERT INTO audit_log(id,actor_id,action,subject_type,subject_id,details) VALUES(${uuidV7()}::uuid,${actorId}::uuid,'rating.moderated','rating',${ratingId},${JSON.stringify({ hidden, reason })}::jsonb)`.execute(
        tx,
      );
    });
  }
  async aggregate(
    targetType: RatingTarget,
    targetId: string,
    variantIds?: string[],
  ): Promise<{ count: number; average: number } | null> {
    // PRODUCT family union: when variantIds are supplied, union counts/stars
    // across the family (targetId included). Single-target behaviour and
    // minimum-count suppression on the combined count are unchanged.
    const ids =
      targetType === 'PRODUCT' && variantIds?.length
        ? [...new Set([targetId, ...variantIds])].slice(0, 21)
        : null;
    const result = ids
      ? await sql<{
          count: string;
          average: string;
        }>`SELECT COUNT(*)::text AS count,AVG(stars)::text AS average FROM ratings WHERE target_type=${targetType} AND target_id=ANY(${ids}::uuid[]) AND NOT hidden`.execute(
          this.db,
        )
      : await sql<{
          count: string;
          average: string;
        }>`SELECT COUNT(*)::text AS count,AVG(stars)::text AS average FROM ratings WHERE target_type=${targetType} AND target_id=${targetId}::uuid AND NOT hidden`.execute(
          this.db,
        );
    const count = Number(result.rows[0]?.count ?? '0');
    if (count < (await this.config.get('ratingAggregateMinimumCount'))) return null;
    return { count, average: Number(result.rows[0]!.average) };
  }
  async listProductReviews(
    callerId: string,
    variantId: string,
    cursor?: string,
    limit?: number,
  ): Promise<{ items: ProductReview[]; nextCursor: string | null }> {
    const pageSize = Math.min(100, Math.max(1, Math.floor(limit ?? 20) || 20));
    // Cursor pagination following the codebase pattern (support list):
    // uuidv7 ids are time-ordered, so id<cursor + ORDER BY id DESC is
    // newest-first with a stable cursor.
    const result = await sql<{
      id: string;
      stars: number;
      comment: string | null;
      created_at: Date | string;
      target_id: string;
      rater_name: string | null;
      mine: boolean;
    }>`SELECT r.id,r.stars,r.comment,r.created_at,r.target_id,COALESCE(NULLIF(trim(u.name),''),'Customer') AS rater_name,(r.rater_id=${callerId}::uuid) AS mine FROM ratings r LEFT JOIN users u ON u.id=r.rater_id WHERE r.target_type='PRODUCT' AND r.target_id=${variantId}::uuid AND NOT r.hidden AND (${cursor ?? null}::uuid IS NULL OR r.id<${cursor ?? null}::uuid) ORDER BY r.id DESC LIMIT ${pageSize + 1}`.execute(
      this.db,
    );
    const rows = result.rows;
    const page = rows.slice(0, pageSize);
    return {
      items: page.map((row) => ({
        id: row.id,
        stars: Number(row.stars),
        comment: row.comment,
        createdAt: new Date(row.created_at).toISOString(),
        raterName: row.rater_name?.trim() ? row.rater_name.trim() : 'Customer',
        mine: Boolean(row.mine),
        targetId: row.target_id,
      })),
      nextCursor: rows.length > pageSize ? page[page.length - 1]!.id : null,
    };
  }
}

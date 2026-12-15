import { HttpException } from '@nestjs/common';
import { sql } from 'kysely';
import type { Database } from '../../platform/database/database.js';
import type { IdentityAccess } from '../../modules/identity/contracts/identity.js';

/**
 * Surface-level store-scope checks for store routes whose contract carries
 * only a resource ID (no store ID to authorize against). The store is
 * always derived server-side from the referenced row, and the manager's
 * live assignment is re-read on every request, so a manager assigned to
 * store A cannot reach store B resources — including resources that are
 * still nominally assigned to them after a revocation — and a supplied
 * store ID can never unlock a resource belonging to another store.
 * Denials answer 404 RESOURCE_NOT_FOUND, matching the downstream
 * assertStoreRole helpers, so cross-store existence is not disclosed.
 */
export class StoreScopeGuard {
  constructor(
    private readonly db: Database,
    private readonly identity: IdentityAccess,
  ) {}

  private denied(): HttpException {
    return new HttpException({ code: 'RESOURCE_NOT_FOUND' }, 404);
  }

  /** The pick task's own store must be one the manager is currently assigned to. */
  async assertPickTaskScope(userId: string, taskId: string): Promise<void> {
    const rows = await sql<{ storeId: string }>`
      SELECT store_id AS "storeId" FROM pick_tasks WHERE id=${taskId}::uuid`.execute(this.db);
    const storeId = rows.rows[0]?.storeId;
    if (!storeId || !(await this.identity.hasStoreRole(userId, storeId, ['STORE_MANAGER'])))
      throw this.denied();
  }

  /**
   * A COD deposit may only name a rider linked to the deposit store — by a
   * delivery task at that store or a prior settlement there (the same link
   * definition as the eligible-riders read). The cash service re-checks the
   * actor's assignment inside its transaction; this check closes the
   * rider/store mismatch the actor check alone cannot see.
   */
  async assertDepositRiderLinked(storeId: string, riderId: string): Promise<void> {
    const rows = await sql<{ linked: boolean }>`
      SELECT EXISTS(
        SELECT 1 FROM delivery_tasks dt
        WHERE dt.store_id=${storeId}::uuid AND dt.rider_id=${riderId}::uuid
      ) OR EXISTS(
        SELECT 1 FROM cod_settlements cs
        WHERE cs.store_id=${storeId}::uuid AND cs.rider_id=${riderId}::uuid
      ) AS linked`.execute(this.db);
    if (rows.rows[0]?.linked !== true) throw this.denied();
  }
}

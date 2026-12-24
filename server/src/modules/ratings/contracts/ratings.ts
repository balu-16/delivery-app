export type RatingTarget = 'ORDER' | 'RIDER' | 'PRODUCT';
export const RATINGS = Symbol('RATINGS');

export interface ProductReview {
  id: string;
  stars: number;
  comment: string | null;
  createdAt: string;
  raterName: string;
  mine: boolean;
  targetId: string;
}

export interface Ratings {
  create(
    userId: string,
    orderId: string,
    input: { targetType: RatingTarget; targetId: string; stars: number; comment?: string },
  ): Promise<string>;
  edit(
    userId: string,
    orderId: string,
    ratingId: string,
    input: { stars: number; comment?: string },
  ): Promise<void>;
  moderate(actorId: string, ratingId: string, hidden: boolean, reason: string): Promise<void>;
  aggregate(
    targetType: RatingTarget,
    targetId: string,
    variantIds?: string[],
  ): Promise<{ count: number; average: number } | null>;
  /** Non-hidden PRODUCT reviews for one variant, newest first. */
  listProductReviews(
    callerId: string,
    variantId: string,
    cursor?: string,
    limit?: number,
  ): Promise<{ items: ProductReview[]; nextCursor: string | null }>;
  /**
   * Direct product submit (no orderId from the client): resolves the
   * caller's most recent DELIVERED order containing the variant within
   * the rating window, then delegates to the shared create core.
   */
  createForProduct(
    userId: string,
    variantId: string,
    input: { stars: number; comment?: string },
  ): Promise<string>;
}

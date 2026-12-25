import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card, shared } from '@/components/connected/Shared';
import { RatingStars } from './RatingStars';
import { colors } from '@/constants/theme';
import { customerApi, type ProductReviewItem, type RatingAggregateView } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

export const NOT_ELIGIBLE_COPY = 'You can rate this product after it has been delivered.';
export const WINDOW_EXPIRED_COPY = 'This product can no longer be rated.';
const NOT_ELIGIBLE_CODES = new Set(['RATING_NOT_ALLOWED', 'RATING_TARGET_INVALID']);

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) return String((error as { code?: unknown }).code ?? '');
  return error instanceof Error ? error.message : '';
}

function firstNameOf(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first || 'Customer';
}

function dateLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Reviews for the selected variant + family-wide aggregate summary.
 * Write-review: the agent may set pending stars / comment text, but
 * `product-detail.review-submit` is SENSITIVE with no activate — a human
 * always confirms submission. Edit-review is intentionally not in the UI v1.
 */
export function ReviewsSection({
  variantId,
  variantIds,
  onAggregate,
  onReviewsLoaded,
}: {
  variantId: string;
  variantIds: string[];
  onAggregate?: (aggregate: RatingAggregateView | null) => void;
  onReviewsLoaded?: (info: { count: number; hasMore: boolean }) => void;
}) {
  const [aggregate, setAggregate] = useState<RatingAggregateView | null>(null);
  const [reviews, setReviews] = useState<ProductReviewItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pendingStars, setPendingStars] = useState(0);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notEligible, setNotEligible] = useState(false);
  const [windowExpired, setWindowExpired] = useState(false);
  const [alreadyRated, setAlreadyRated] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const commentRef = useRef<ComponentRef<typeof TextInput>>(null);
  const submitRef = useRef<ComponentRef<typeof View>>(null);
  const summaryRef = useRef<ComponentRef<typeof View>>(null);
  const loadMoreRef = useRef<ComponentRef<typeof View>>(null);
  const familyKey = variantIds.join(',');

  useAgentTarget('product-detail.review-comment', {
    measure: () => measureNode(commentRef.current),
    focus: () => commentRef.current?.focus(),
    setText: (value: string) => setComment(value),
    meta: { label: 'Review comment box', kind: 'input', value: comment },
  });
  // SENSITIVE: intentionally no activate — the agent highlights and hands
  // back to the human; only a human tap submits a review.
  useAgentTarget('product-detail.review-submit', {
    measure: () => measureNode(submitRef.current),
    meta: { label: 'Submit review button', kind: 'sensitive' },
  });

  const loadAggregate = useCallback(async (ids: string[]) => {
    try {
      const token = await accessToken();
      const result = await customerApi.ratingAggregate(token, ids);
      setAggregate(result?.aggregate ?? null);
      onAggregate?.(result?.aggregate ?? null);
    } catch {
      setAggregate(null);
      onAggregate?.(null);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadReviews = useCallback(async (cursor?: string) => {
    setLoading(true);
    try {
      const token = await accessToken();
      const page = await customerApi.productReviews(token, variantId, cursor, 20);
      setLoadFailed(false);
      setNextCursor(page?.nextCursor ?? null);
      setReviews((prev) => {
        const next = cursor ? [...prev, ...(page?.items ?? [])] : page?.items ?? [];
        // Report loaded count upward so the page rating row does not claim
        // 'No ratings yet' when the family aggregate is suppressed (<5)
        // but this variant already has reviews.
        onReviewsLoaded?.({ count: next.length, hasMore: (page?.nextCursor ?? null) !== null });
        return next;
      });
    } catch {
      if (!cursor) setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [variantId]);

  useAgentTarget('product-detail.reviews-load-more', {
    measure: () => measureNode(loadMoreRef.current),
    activate: () => { if (!loading && nextCursor) void loadReviews(nextCursor); },
    meta: { label: 'Load more reviews button', kind: 'button' },
  });
  // Measure-only INFO target: lets the model read the aggregate/count
  // state in the latest snapshot instead of guessing completion.
  useAgentTarget('product-detail.rating-summary', {
    measure: () => measureNode(summaryRef.current),
    meta: {
      label: (aggregate
        ? `Rated ${aggregate.average} out of 5 from ${aggregate.count} ratings`
        : reviews.length
          ? `${reviews.length} customer ${reviews.length === 1 ? 'review' : 'reviews'}`
          : 'No ratings yet').slice(0, 160),
      kind: 'text',
    },
  });

  // Reset the form when the product changes (state adjusted during render,
  // not in an effect — https://react.dev/learn/you-might-not-need-an-effect).
  const productKey = `${variantId}|${familyKey}`;
  const [loadedFor, setLoadedFor] = useState(productKey);
  if (loadedFor !== productKey) {
    setLoadedFor(productKey);
    setPendingStars(0);
    setComment('');
    setNotEligible(false);
    setWindowExpired(false);
    setAlreadyRated(false);
    setSubmitError(null);
    setReviews([]);
  }
  useEffect(() => {
    // Fetch after commit; results arrive asynchronously (never a sync
    // setState inside the effect body). Skipped if the product changed.
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      void loadAggregate(familyKey ? familyKey.split(',') : [variantId]);
      void loadReviews();
    });
    return () => { cancelled = true; };
  }, [variantId, familyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const mine = reviews.find((r) => r.mine) ?? null;

  const onSubmit = async () => {
    if (submitting || pendingStars < 1) return;
    setSubmitting(true);
    setSubmitError(null);
    setNotEligible(false);
    setWindowExpired(false);
    setAlreadyRated(false);
    try {
      const token = await accessToken();
      await customerApi.submitProductRating(token, variantId, pendingStars, comment || undefined);
      setPendingStars(0);
      setComment('');
      await loadReviews();
      await loadAggregate(familyKey ? familyKey.split(',') : [variantId]);
    } catch (error) {
      const code = errorCode(error);
      if (NOT_ELIGIBLE_CODES.has(code)) {
        setNotEligible(true);
      } else if (code === 'RATING_WINDOW_EXPIRED') {
        setWindowExpired(true);
      } else if (code === 'RATING_EXISTS') {
        // Caller's own review may be beyond the loaded first page, so the
        // mine-box may not render — tell them plainly and refresh the list.
        setAlreadyRated(true);
        await loadReviews();
      } else {
        setSubmitError('Couldn’t submit your review. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card>
      <AppText style={shared.label}>Ratings and reviews</AppText>
      <View ref={summaryRef}>
      {aggregate ? (
        <View style={styles.summary}>
          <RatingStars value={aggregate.average} count={aggregate.count} size={20} />
          <AppText style={shared.muted}>{aggregate.count} {aggregate.count === 1 ? 'rating' : 'ratings'}</AppText>
        </View>
      ) : reviews.length > 0 ? (
        // Aggregate suppressed (family count below minimum) but this
        // variant already has loaded reviews — never claim none exist.
        <AppText style={shared.muted}>{reviews.length}{nextCursor ? '+' : ''} customer {reviews.length === 1 ? 'review' : 'reviews'}</AppText>
      ) : (
        <AppText style={shared.muted}>No ratings yet for this product.</AppText>
      )}
      </View>

      {loadFailed ? <AppText style={shared.muted}>Couldn’t load reviews.</AppText> : null}

      {reviews.map((review) => (
        <View key={review.id} style={styles.review} testID={`review-${review.id}`}>
          <View style={styles.reviewHead}>
            <RatingStars value={review.stars} size={14} showText={false} />
            <AppText style={styles.reviewer}>{firstNameOf(review.raterName)}{review.mine ? ' (you)' : ''}</AppText>
            <AppText style={shared.muted}>{dateLabel(review.createdAt)}</AppText>
          </View>
          {review.comment ? <AppText style={shared.body}>{review.comment}</AppText> : null}
        </View>
      ))}

      {nextCursor ? (
        <View ref={loadMoreRef}><Button label={loading ? 'Loading…' : 'Load more reviews'} variant="soft" size="sm" disabled={loading} onPress={() => void loadReviews(nextCursor)} /></View>
      ) : null}

      {mine ? (
        <View style={styles.mineBox}>
          <AppText style={shared.label}>Your rating</AppText>
          <RatingStars value={mine.stars} showText={false} />
          {mine.comment ? <AppText style={shared.body}>{mine.comment}</AppText> : null}
          <AppText style={shared.muted}>You have already rated this product.</AppText>
        </View>
      ) : (
        <View style={styles.form}>
          <AppText style={shared.label}>Rate this product</AppText>
          <RatingStars value={pendingStars} interactive onRate={setPendingStars} size={28} showText={false} />
          <TextInput
            ref={commentRef}
            style={[shared.input, styles.commentInput]}
            value={comment}
            onChangeText={setComment}
            placeholder="Share your experience (optional)"
            placeholderTextColor="#98866F"
            accessibilityLabel="Review comment"
            multiline
          />
          {notEligible ? <AppText style={styles.notEligible}>{NOT_ELIGIBLE_COPY}</AppText> : null}
          {windowExpired ? <AppText style={styles.notEligible}>{WINDOW_EXPIRED_COPY}</AppText> : null}
          {alreadyRated ? <AppText style={styles.notEligible}>You have already rated this product.</AppText> : null}
          {!!submitError ? <AppText style={styles.errorText}>{submitError}</AppText> : null}
          <View ref={submitRef}>
            <Button
              label={submitting ? 'Submitting…' : 'Submit review'}
              disabled={submitting || pendingStars < 1}
              loading={submitting}
              onPress={() => void onSubmit()}
            />
          </View>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  summary: { gap: 4 },
  review: { gap: 4, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10 },
  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  reviewer: { color: colors.text, fontSize: 12 },
  mineBox: { gap: 6, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10 },
  form: { gap: 10, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12 },
  commentInput: { minHeight: 46, textAlignVertical: 'top' },
  notEligible: { color: colors.textSecondary, fontSize: 12, lineHeight: 18 },
  errorText: { color: colors.danger, fontSize: 12, lineHeight: 18 },
});

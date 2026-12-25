import { useCallback, useRef, type ComponentRef } from 'react';
import { Dimensions, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';
import {
  getRegisteredTarget,
  useAgentList,
  useAgentScroller,
  type AgentListItem,
} from '@/store/agentUiStore';

/**
 * Agent scrolling for a plain ScrollView screen: registers the screen's
 * scroller (scroll up/down) and, optionally, a list summary of ALL its items
 * so the model can see off-screen items and `scrollTo` one. Items inside a
 * ScrollView stay mounted, so scroll-to-item measures the item's own
 * registered target and scrolls it into the upper third of the window.
 *
 * Spread the returned props on the ScrollView:
 *   const scroll = useAgentScrollView({ listId: 'addresses', items, targetIdFor });
 *   <ScrollView {...scroll.props} ...>
 */
export function useAgentScrollView(opts: {
  active?: boolean;
  listId?: string;
  items?: AgentListItem[];
  total?: number;
  /** Registered target id of an item (measured for scroll-to-item). */
  targetIdFor?: (key: string) => string;
} = {}) {
  const active = opts.active ?? true;
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const scrollBy = useCallback((dy: number) => {
    const node = ref.current as { scrollTo?: (args: { y: number; animated?: boolean }) => void } | null;
    node?.scrollTo?.({ y: Math.max(0, offset.current + dy), animated: true });
  }, []);
  useAgentScroller(active, scrollBy);
  const targetIdFor = opts.targetIdFor;
  useAgentList(opts.listId ?? '', active && Boolean(opts.listId), {
    items: opts.items ?? [],
    ...(opts.total !== undefined ? { total: opts.total } : {}),
    scrollToKey: async (key) => {
      if (!targetIdFor) return false;
      const target = getRegisteredTarget(targetIdFor(key));
      const rect = await target?.target.measure().catch(() => null);
      if (!rect) return false;
      const height = Dimensions.get('window').height || 0;
      scrollBy(rect.y - height * 0.3);
      return true;
    },
  });
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);
  return { ref, props: { ref, onScroll, scrollEventThrottle: 16 } };
}

/** scrollToKey for a virtualized FlatList: resolves the item's index and
 *  calls scrollToIndex (row index when the list has several columns). */
export function flatListScrollToKey<T>(
  list: { scrollToIndex?: (args: { index: number; animated?: boolean; viewPosition?: number }) => void } | null,
  data: readonly T[],
  keyOf: (item: T) => string,
  key: string,
  numColumns = 1,
): boolean {
  const index = data.findIndex((item) => keyOf(item) === key);
  if (index < 0 || !list?.scrollToIndex) return false;
  try {
    list.scrollToIndex({ index: Math.floor(index / Math.max(1, numColumns)), animated: true, viewPosition: 0.3 });
    return true;
  } catch {
    return false;
  }
}

/** Plain-language label for a list item summary (first non-empty field). */
export function pickLabel(item: unknown, keys: string[] = ['title', 'name', 'line1', 'subject', 'label', 'body', 'message']): string {
  const record = (item ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 160);
  }
  return '';
}

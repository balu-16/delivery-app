import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { FlatList, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useProductPhoto } from '@/components/connected/useProductPhoto';
import { colors } from '@/constants/theme';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

function GalleryPage({ path, name, width, height }: { path: string | null; name: string; width: number; height: number }) {
  const photo = useProductPhoto(path, name);
  return (
    <View style={[styles.page, { width, height }]}>
      {photo.source ? (
        <Image
          source={photo.source}
          placeholder={photo.placeholder}
          cachePolicy="memory-disk"
          onError={photo.onError}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          accessibilityLabel={photo.illustrative ? `${name}, illustration` : name}
        />
      ) : (
        <Ionicons name="leaf-outline" size={56} color={colors.green} />
      )}
      {photo.illustrative ? <AppText style={styles.illustration}>Illustration</AppText> : null}
    </View>
  );
}

function GalleryDot({ index, active, onGo }: { index: number; active: boolean; onGo: (index: number) => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`product-detail.gallery:${index}`, {
    measure: () => measureNode(ref.current),
    activate: () => onGo(index),
    meta: { label: `Photo ${index + 1}`, kind: 'button' },
  });
  return (
    <Pressable
      ref={ref}
      onPress={() => onGo(index)}
      accessibilityRole="button"
      accessibilityLabel={`Photo ${index + 1}`}
      accessibilityState={{ selected: active }}
      hitSlop={8}
      style={styles.dotHit}
    >
      <View style={[styles.dot, active ? styles.dotActive : null]} />
    </Pressable>
  );
}

/**
 * Multi-image horizontal pager (expo-image cover) with dot indicators.
 * Per-image fallback goes through useProductPhoto (illustration when the
 * remote image is missing/unreachable). Back/favourite are page overlays.
 * Dots are tappable and agent-registered (`product-detail.gallery:<i>`,
 * activate = scrollToIndex) because the pager exposes scrollTo.
 */
export function ProductGallery({ images, name, height = 320 }: { images: string[]; name: string; height?: number }) {
  const { width } = useWindowDimensions();
  const listRef = useRef<FlatList<string | null>>(null);
  const pages: (string | null)[] = images.length ? images : [null];
  const [index, setIndex] = useState(0);

  const goToPage = useCallback((page: number) => {
    setIndex(page);
    try {
      listRef.current?.scrollToIndex({ index: page, animated: true });
    } catch {
      /* FlatList not laid out yet — index state still reflects intent */
    }
  }, []);

  return (
    <View style={[styles.wrap, { height }]}>
      <FlatList
        ref={listRef}
        data={pages}
        keyExtractor={(path, i) => `${path ?? 'fallback'}-${i}`}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(event) => {
          const next = Math.round(event.nativeEvent.contentOffset.x / Math.max(1, width));
          setIndex(Math.min(Math.max(0, next), pages.length - 1));
        }}
        renderItem={({ item }) => <GalleryPage path={item} name={name} width={width} height={height} />}
      />
      {pages.length > 1 ? (
        <View style={styles.dots}>
          {pages.map((_, i) => (
            <GalleryDot key={i} index={i} active={i === index} onGo={goToPage} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', backgroundColor: colors.greenIce, overflow: 'hidden' },
  page: { alignItems: 'center', justifyContent: 'center' },
  illustration: { position: 'absolute', bottom: 6, right: 6, fontSize: 9, color: colors.textSecondary, backgroundColor: 'rgba(255,255,255,0.9)', paddingHorizontal: 4, borderRadius: 4 },
  dots: { position: 'absolute', bottom: 12, alignSelf: 'center', flexDirection: 'row', gap: 2 },
  dotHit: { padding: 6, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.65)' },
  dotActive: { backgroundColor: colors.star, width: 18 },
});

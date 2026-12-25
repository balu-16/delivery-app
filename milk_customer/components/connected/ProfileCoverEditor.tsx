import { Ionicons } from '@expo/vector-icons';
import { Image, type ImageProps } from 'expo-image';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { images } from '@/constants/assets';
import { colors, fonts } from '@/constants/theme';
import { useMotionEnabled } from '@/hooks/useMotionEnabled';
import { ApiError } from '@/src/api/client';
import {
  coverMediaUrl,
  profileCoverApi,
  type CoverSelection,
  type ProfileCover,
} from '@/src/api/profile-cover';
import { accessToken } from '@/src/auth/session';
import {
  CENTERED_CROP,
  COVER_MAX_ZOOM,
  COVER_RATIO,
  coverCropRect,
  panCoverCrop,
  type CoverCrop,
} from '@/src/profile/cover-crop';
import {
  deleteCoverTemp,
  pickCoverPhoto,
  prepareCoverUpload,
  uploadCoverPhoto,
  type CoverPhoto,
} from '@/src/profile/cover-photo';
import { useCustomer } from '@/src/store/customer';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

const presets = {
  'calf-at-sunrise': { title: 'Calf at sunrise', image: images.profileBanner },
  'farm-meadow': { title: 'Farm meadow', image: images.homeHero },
};
type PresetId = keyof typeof presets;
type Draft =
  { kind: 'default' } | { kind: 'preset'; presetId: PresetId } | { kind: 'photo'; photo: CoverPhoto };

export function profileCoverSource(cover?: ProfileCover): ImageProps['source'] {
  if (cover?.kind === 'preset' && cover.presetId)
    return presets[cover.presetId]?.image ?? images.profileBanner;
  if (cover?.kind === 'photo' && cover.imageUrl) {
    try {
      return { uri: coverMediaUrl(cover.imageUrl).href };
    } catch {
      return images.profileBanner;
    }
  }
  return images.profileBanner;
}

function CropPreview({
  photo,
  crop,
  disabled,
  onChange,
}: {
  photo: CoverPhoto;
  crop: CoverCrop;
  disabled: boolean;
  onChange: (crop: CoverCrop) => void;
}) {
  const [width, setWidth] = useState(0);
  const start = useRef({ x: 0, y: 0, crop });
  const rect = coverCropRect(photo, crop);
  const scale = width / rect.width;
  const zoom = (step: number) =>
    onChange({ ...crop, zoom: Math.min(COVER_MAX_ZOOM, Math.max(1, crop.zoom + step)) });
  const zoomOutRef = useRef<ComponentRef<typeof View>>(null);
  const zoomInRef = useRef<ComponentRef<typeof View>>(null);
  const centerRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('profile-cover.zoom-out', { measure: () => measureNode(zoomOutRef.current), activate: () => { if (!disabled && crop.zoom > 1) zoom(-0.25); }, meta: { label: 'Zoom cover out button', kind: 'button' }, overlay: true });
  useAgentTarget('profile-cover.zoom-in', { measure: () => measureNode(zoomInRef.current), activate: () => { if (!disabled && crop.zoom < COVER_MAX_ZOOM) zoom(0.25); }, meta: { label: 'Zoom cover in button', kind: 'button' }, overlay: true });
  useAgentTarget('profile-cover.center', { measure: () => measureNode(centerRef.current), activate: () => { if (!disabled) onChange(CENTERED_CROP); }, meta: { label: 'Center cover photo button', kind: 'button' }, overlay: true });
  const accessibilityMoves: Record<string, [number, number]> = {
    left: [24, 0],
    right: [-24, 0],
    up: [0, 24],
    down: [0, -24],
  };
  return (
    <>
      <View
        onStartShouldSetResponder={() => !disabled}
        onResponderGrant={({ nativeEvent }) => {
          start.current = { x: nativeEvent.pageX, y: nativeEvent.pageY, crop };
        }}
        onResponderMove={({ nativeEvent }) => {
          if (disabled || width === 0) return;
          const initial = start.current;
          onChange(
            panCoverCrop(
              photo,
              initial.crop,
              nativeEvent.pageX - initial.x,
              nativeEvent.pageY - initial.y,
              width,
            ),
          );
        }}
        accessible
        accessibilityLabel="Cover crop. Drag to reposition the photo."
        accessibilityActions={[
          { name: 'left', label: 'Move crop left' },
          { name: 'right', label: 'Move crop right' },
          { name: 'up', label: 'Move crop up' },
          { name: 'down', label: 'Move crop down' },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          const movement = accessibilityMoves[nativeEvent.actionName];
          if (!disabled && width > 0 && movement)
            onChange(panCoverCrop(photo, crop, ...movement, width));
        }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        style={styles.frame}
      >
        {width > 0 && (
          <Image
            source={photo.uri}
            cachePolicy="none"
            contentFit="fill"
            style={{
              position: 'absolute',
              width: photo.width * scale,
              height: photo.height * scale,
              left: -rect.originX * scale,
              top: -rect.originY * scale,
            }}
          />
        )}
      </View>
      <AppText allowFontScaling style={styles.cropHint}>
        Drag to reposition your photo.
      </AppText>
      <View style={styles.zoom}>
        <View ref={zoomOutRef}><Button
          label="Zoom out"
          icon="remove"
          variant="outline"
          disabled={disabled || crop.zoom <= 1}
          onPress={() => zoom(-0.25)}
        /></View>
        <View ref={zoomInRef}><Button
          label="Zoom in"
          icon="add"
          variant="outline"
          disabled={disabled || crop.zoom >= COVER_MAX_ZOOM}
          onPress={() => zoom(0.25)}
        /></View>
        <View ref={centerRef}><Button
          label="Center"
          variant="ghost"
          disabled={disabled}
          onPress={() => onChange(CENTERED_CROP)}
        /></View>
      </View>
    </>
  );
}

/** Farm-preset thumbnail: registers as a screen-agent target while shown. */
function CoverPresetButton({ presetId, title, image, selected, disabled, onChoose }: { presetId: PresetId; title: string; image: ImageProps['source']; selected: boolean; disabled: boolean; onChoose: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`profile-cover.preset:${presetId}`, {
    overlay: true,
    measure: () => measureNode(ref.current),
    activate: () => { if (!disabled) onChoose(); },
    meta: { label: `Choose cover preset ${title}${selected ? ', selected' : ''}`, kind: 'button' },
  });
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      disabled={disabled}
      onPress={onChoose}
      style={[styles.preset, selected && styles.selected]}
    >
      <Image source={image} style={styles.thumbnail} contentFit="cover" />
      <AppText allowFontScaling style={styles.presetLabel}>
        {title}
      </AppText>
    </Pressable>
  );
}

export function ProfileCoverEditor({
  userId,
  cover,
  coverFailed,
  onRefresh,
  onSave,
  onClose,
}: {
  userId: string;
  cover?: ProfileCover;
  coverFailed: boolean;
  onRefresh: () => Promise<ProfileCover | null>;
  onSave: (cover: ProfileCover) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const motion = useMotionEnabled();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [crop, setCrop] = useState(CENTERED_CROP);
  const [working, setWorking] = useState<'picking' | 'preparing' | 'uploading' | 'saving' | null>(null);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const draftFile = useRef<string | null>(null);
  const uploaded = useRef<{ key: string; mediaId: string } | null>(null);
  const isCurrent = (request: AbortController) =>
    !request.signal.aborted && useCustomer.getState().profile?.userId === userId;

  useEffect(
    () => () => {
      operation.current?.abort();
      if (draftFile.current) void deleteCoverTemp(draftFile.current);
    },
    [],
  );

  const choose = (next: Draft) => {
    if (draftFile.current) void deleteCoverTemp(draftFile.current);
    draftFile.current = next.kind === 'photo' ? next.photo.uri : null;
    uploaded.current = null;
    setDraft(next);
    setCrop(CENTERED_CROP);
    setError('');
  };

  const pick = async () => {
    if (operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setError('');
    setWorking('picking');
    try {
      const photo = await pickCoverPhoto();
      if (!photo) return;
      if (isCurrent(request)) choose({ kind: 'photo', photo });
      else await deleteCoverTemp(photo.uri);
    } catch {
      if (isCurrent(request))
        setError('Couldn’t open that photo. Check photo access or try another image.');
    } finally {
      operation.current = null;
      if (isCurrent(request)) setWorking(null);
    }
  };

  const save = async () => {
    if (!draft || !cover || operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setWorking(draft.kind === 'photo' ? 'preparing' : 'saving');
    setError('');
    let outputUri: string | undefined;
    try {
      const token = await accessToken();
      if (!isCurrent(request)) return;
      let selection: CoverSelection;
      if (draft.kind === 'photo') {
        const key = JSON.stringify(coverCropRect(draft.photo, crop));
        if (uploaded.current?.key !== key) {
          const prepared = await prepareCoverUpload(draft.photo, crop);
          outputUri = prepared.uri;
          if (!isCurrent(request)) return;
          setWorking('uploading');
          const target = await profileCoverApi.target(token, prepared.data.size, request.signal);
          await uploadCoverPhoto(target, prepared.data, request.signal);
          if (!isCurrent(request)) return;
          uploaded.current = { key, mediaId: target.mediaId };
        }
        selection = { kind: 'photo', mediaId: uploaded.current.mediaId };
      } else {
        selection = draft;
      }
      if (!isCurrent(request)) return;
      setWorking('saving');
      const result = await profileCoverApi.save(token, selection, cover.version, request.signal);
      if (isCurrent(request)) onSave(result);
    } catch (cause) {
      if (!isCurrent(request)) return;
      const code = cause instanceof ApiError ? cause.code : '';
      if (code === 'CONCURRENT_MODIFICATION') {
        const latest = await onRefresh();
        if (isCurrent(request))
          setError(
            latest
              ? 'Your cover changed on another device. Review the preview and save again to use this choice.'
              : 'Your cover changed. Reload it before saving again.',
          );
      } else {
        if (['UPLOAD_EXPIRED', 'MEDIA_NOT_FOUND', 'UPLOAD_NOT_RECEIVED', 'INVALID_MEDIA'].includes(code))
          uploaded.current = null;
        setError('Couldn’t save your cover. Your previous cover is still shown. Try again.');
      }
    } finally {
      if (outputUri) await deleteCoverTemp(outputUri);
      operation.current = null;
      if (isCurrent(request)) setWorking(null);
    }
  };

  const preview =
    draft?.kind === 'preset'
      ? presets[draft.presetId].image
      : draft
        ? images.profileBanner
        : profileCoverSource(cover);
  const selectedPreset =
    draft?.kind === 'preset'
      ? draft.presetId
      : !draft && cover?.kind === 'preset'
        ? cover.presetId
        : null;
  const saveLabel =
    working === 'preparing'
      ? 'Preparing photo…'
      : working === 'uploading'
        ? 'Uploading photo…'
        : working === 'saving'
          ? 'Saving cover…'
          : 'Save cover';

  const closeRef = useRef<ComponentRef<typeof Pressable>>(null);
  const choosePhotoRef = useRef<ComponentRef<typeof View>>(null);
  const restoreDefaultRef = useRef<ComponentRef<typeof View>>(null);
  const reloadRef = useRef<ComponentRef<typeof View>>(null);
  const saveCoverRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('profile-cover.close', { measure: () => measureNode(closeRef.current), activate: onClose, meta: { label: 'Close cover editor button', kind: 'button' }, overlay: true });
  useAgentTarget('profile-cover.choose-photo', { measure: () => measureNode(choosePhotoRef.current), activate: () => { if (!working) void pick(); }, meta: { label: 'Choose photo cover button', kind: 'button' }, overlay: true });
  useAgentTarget('profile-cover.restore-default', { measure: () => measureNode(restoreDefaultRef.current), activate: () => { if (!working) choose({ kind: 'default' }); }, meta: { label: 'Restore default cover button', kind: 'button' }, overlay: true });
  useAgentTarget('profile-cover.reload', { measure: () => measureNode(reloadRef.current), activate: () => { if (!working) void onRefresh(); }, meta: { label: 'Reload saved cover button', kind: 'button' }, overlay: true });
  // SENSITIVE: saving the cover commits it — measure only, a human taps it.
  useAgentTarget('profile-cover.save', { measure: () => measureNode(saveCoverRef.current), meta: { label: 'Save cover button', kind: 'sensitive' }, overlay: true });

  return (
    <Modal
      visible
      animationType={motion ? 'slide' : 'none'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Screen>
        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingTop: insets.top + 14, paddingBottom: insets.bottom + 24 },
          ]}
        >
          <View style={styles.heading}>
            <AppText allowFontScaling accessibilityRole="header" style={styles.title}>
              Change cover
            </AppText>
            <Pressable
              ref={closeRef}
              accessibilityRole="button"
              accessibilityLabel="Close cover editor"
              onPress={onClose}
              style={styles.close}
            >
              <Ionicons name="close" size={24} color={colors.brownDark} />
            </Pressable>
          </View>
          {draft?.kind === 'photo' ? (
            <CropPreview photo={draft.photo} crop={crop} disabled={!!working} onChange={setCrop} />
          ) : (
            <View style={styles.frame}>
              <Image
                source={preview}
                cachePolicy="none"
                style={StyleSheet.absoluteFill}
                contentFit="cover"
              />
            </View>
          )}
          <View ref={choosePhotoRef}><Button
            label="Choose photo"
            icon="images-outline"
            variant="soft"
            fullWidth
            disabled={!!working}
            onPress={() => void pick()}
          /></View>
          <AppText allowFontScaling accessibilityRole="header" style={styles.presetHeading}>
            Farm presets
          </AppText>
          <View style={styles.presets}>
            {(Object.keys(presets) as PresetId[]).map((id) => (
              <CoverPresetButton
                key={id}
                presetId={id}
                title={presets[id].title}
                image={presets[id].image}
                selected={id === selectedPreset}
                disabled={!!working}
                onChoose={() => choose({ kind: 'preset', presetId: id })}
              />
            ))}
          </View>
          <View ref={restoreDefaultRef}><Button
            label="Restore default"
            variant="outline"
            fullWidth
            disabled={!!working}
            onPress={() => choose({ kind: 'default' })}
          /></View>
          {coverFailed && (
            <View ref={reloadRef}><Button
              label="Reload saved cover"
              size="sm"
              variant="outline"
              onPress={() => void onRefresh()}
              disabled={!!working}
            /></View>
          )}
          {error ? (
            <AppText allowFontScaling accessibilityLiveRegion="polite" style={styles.error}>
              {error}
            </AppText>
          ) : null}
          <View ref={saveCoverRef}><Button
            label={saveLabel}
            fullWidth
            loading={!!working && working !== 'picking'}
            disabled={!cover || !draft || !!working}
            onPress={() => void save()}
          /></View>
        </ScrollView>
      </Screen>
    </Modal>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, gap: 16, width: '100%', maxWidth: 600, alignSelf: 'center' },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  title: { fontFamily: fonts.bold, fontSize: 24, color: colors.brownDark },
  close: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  frame: {
    aspectRatio: COVER_RATIO,
    backgroundColor: colors.cream,
    borderRadius: 19,
    overflow: 'hidden',
  },
  cropHint: { color: colors.textSecondary, fontSize: 13, textAlign: 'center' },
  zoom: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  presetHeading: { fontFamily: fonts.semibold, fontSize: 16, color: colors.brownDark },
  presets: { flexDirection: 'row', gap: 12 },
  preset: {
    flex: 1,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: colors.line,
    overflow: 'hidden',
    backgroundColor: colors.surfaceRaised,
  },
  selected: { borderColor: colors.green },
  thumbnail: { width: '100%', aspectRatio: COVER_RATIO },
  presetLabel: { color: colors.brownDark, padding: 8, fontSize: 12, fontFamily: fonts.medium },
  error: { color: colors.danger },
});

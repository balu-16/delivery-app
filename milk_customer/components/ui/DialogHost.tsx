import { useRef, type ComponentRef } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { colors, fonts } from '@/constants/theme';
import { dialogButtonId, useDialogStore, type DialogButton } from '@/src/ui/dialog';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

/** One dialog button: a real Pressable registered as an agent target.
 *  Non-cancel buttons are sensitive (deny-list), so the agent can point at
 *  them but only the human presses them. */
function DialogAction({ button, onPress }: { button: DialogButton; onPress: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  const id = dialogButtonId(button);
  const cancel = button.style === 'cancel';
  useAgentTarget(id, {
    measure: () => measureNode(ref.current),
    ...(cancel ? { activate: onPress } : {}),
    meta: { label: `${button.text} button in dialog`, kind: cancel ? 'button' : 'sensitive' },
    anyRoute: true, overlay: true,
  });
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={button.text}
      onPress={onPress}
      style={[styles.action, button.style === 'destructive' ? styles.destructive : cancel ? styles.cancel : styles.primary]}
    >
      <AppText style={[styles.actionText, cancel ? { color: colors.text } : { color: colors.inverse }]}>{button.text}</AppText>
    </Pressable>
  );
}

/** Renders the oldest queued dialog. Mounted once in the root layout. */
export function DialogHost() {
  const current = useDialogStore((state) => state.queue[0]);
  const close = useDialogStore((state) => state.close);
  const messageRef = useRef<ComponentRef<typeof View>>(null);
  // The dialog text itself is part of the snapshot (read-only), so the
  // agent can tell the user what is being asked.
  useAgentTarget(current ? 'dialog.message' : '', {
    measure: () => measureNode(messageRef.current),
    meta: { label: `Dialog: ${current?.title ?? ''}${current?.message ? ` — ${current.message}` : ''}`.slice(0, 160), kind: 'dialog' },
    anyRoute: true, overlay: true,
  });
  if (!current) return null;
  const dismiss = (button?: DialogButton) => {
    close(current.id);
    button?.onPress?.();
  };
  const cancelButton = current.buttons.find((button) => button.style === 'cancel');
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => dismiss(cancelButton)}>
      <View style={styles.backdrop}>
        <View ref={messageRef} style={styles.card} accessibilityViewIsModal>
          <AppText style={styles.title}>{current.title}</AppText>
          {current.message ? <AppText style={styles.message}>{current.message}</AppText> : null}
          <View style={styles.actions}>
            {current.buttons.map((button, index) => (
              <DialogAction key={`${current.id}:${index}`} button={button} onPress={() => dismiss(button)} />
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(20,24,16,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 420, backgroundColor: colors.surfaceRaised, borderRadius: 20, padding: 20, gap: 12 },
  title: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 24, color: colors.brownDark },
  message: { fontSize: 14, lineHeight: 20, color: colors.text },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  action: { minHeight: 44, paddingHorizontal: 16, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.green },
  destructive: { backgroundColor: colors.danger },
  cancel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  actionText: { fontFamily: fonts.semibold, fontSize: 14 },
});

import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { shared } from '@/components/connected/Shared';
import { colors, fonts } from '@/constants/theme';
import { agentStrings } from '@/src/agent/strings';
import { useMiloRun } from '@/src/agent/run-manager';
import { useCustomer } from '@/src/store/customer';

/**
 * Typed entry to the SAME visible screen agent that "Hey Milo" drives.
 * Opens over any signed-in screen; when Milo asked a question, it shows the
 * question and the typed text answers it (a command verb or "New task"
 * starts fresh). These are Milo's own controls, so they are not agent
 * targets (agent-exempt).
 */
export function MiloTextEntry() {
  const localeStored = useCustomer((state) => state.profile?.locale);
  const t = agentStrings(localeStored);
  const open = useMiloRun((state) => state.entryOpen);
  const phase = useMiloRun((state) => state.phase);
  const question = useMiloRun((state) => state.question);
  const closeEntry = useMiloRun((state) => state.closeEntry);
  const [text, setText] = useState('');
  const insets = useSafeAreaInsets();
  const asking = (phase === 'asking' || phase === 'awaiting-user') && !!question;
  const submit = () => {
    const value = text.trim();
    if (!value) return;
    if (useMiloRun.getState().start(value, 'text')) setText('');
  };
  return (
    <Modal visible={open} transparent animationType="slide" statusBarTranslucent onRequestClose={closeEntry}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
      {/* agent-exempt: backdrop closes Milo's own entry sheet */}
      <Pressable accessibilityRole="button" accessibilityLabel={t.close} style={StyleSheet.absoluteFill} onPress={closeEntry} />
      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <AppText style={styles.title}>{t.typeToMilo}</AppText>
      <View style={styles.body}>
        {asking ? (
          <View style={styles.question}>
            <AppText style={styles.questionLabel}>{t.miloAsked}</AppText>
            <AppText style={shared.body}>{question}</AppText>
          </View>
        ) : null}
        <View style={styles.row}>
          {/* agent-exempt: Milo's own typed-entry box */}
          <TextInput
            style={[shared.input, styles.input]}
            value={text}
            onChangeText={setText}
            placeholder={asking ? t.answerPlaceholder : t.askPlaceholder}
            placeholderTextColor="#98866F"
            accessibilityLabel={asking ? t.typeAnswer : t.typeToMilo}
            maxLength={500}
            autoFocus
            returnKeyType="send"
            onSubmitEditing={submit}
          />
          {/* agent-exempt: Milo's own send control */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.sendToMilo}
            disabled={!text.trim()}
            onPress={submit}
            style={[styles.send, !text.trim() ? styles.disabled : null]}
          >
            <Ionicons name="arrow-up" size={20} color={colors.inverse} />
          </Pressable>
        </View>
        {asking ? (
          // agent-exempt: Milo's own "start over" control
          <Pressable accessibilityRole="button" onPress={() => useMiloRun.getState().newTask()} style={styles.newTask}>
            <AppText style={styles.link}>{t.newTask}</AppText>
          </Pressable>
        ) : null}
      </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20,24,16,0.35)' },
  sheet: { backgroundColor: colors.surfaceRaised, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, paddingTop: 16, gap: 12 },
  title: { fontFamily: fonts.bold, fontSize: 18, color: colors.brownDark },
  body: { gap: 12, paddingBottom: 8 },
  question: { gap: 4, padding: 12, borderRadius: 12, backgroundColor: colors.surface },
  questionLabel: { fontFamily: fonts.semibold, fontSize: 12, color: colors.textSecondary },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { flex: 1 },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.45 },
  newTask: { alignSelf: 'flex-start', paddingVertical: 6 },
  link: { color: colors.green, fontFamily: fonts.semibold },
});

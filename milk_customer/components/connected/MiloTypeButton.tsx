import { Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '@/constants/theme';
import { agentStrings } from '@/src/agent/strings';
import { useMiloRun } from '@/src/agent/run-manager';
import { useCustomer } from '@/src/store/customer';

/** Small "Type to Milo" control (visible when the assistant is available). */
export function MiloTypeButton({ style }: { style?: object }) {
  const localeStored = useCustomer((state) => state.profile?.locale);
  const t = agentStrings(localeStored);
  const available = useMiloRun((state) => state.available);
  const openEntry = useMiloRun((state) => state.openEntry);
  if (!available) return null;
  return (
    // agent-exempt: Milo's own entry button
    <Pressable accessibilityRole="button" accessibilityLabel={t.typeToMilo} hitSlop={10} onPress={openEntry} style={style}>
      <Ionicons name="chatbox-ellipses-outline" size={22} color={colors.green} />
    </Pressable>
  );
}

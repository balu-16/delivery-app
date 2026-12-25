import { useRef, type ComponentRef, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';

/**
 * Read-only information for the screen agent: status/error/empty messages,
 * totals, delivery progress. Registers a measure-only `kind: 'text'`
 * element whose label is the plain text the user is reading, so Milo can
 * answer from it without a screenshot. Never use for secrets (codes, OTPs).
 */
export function AgentInfo({ agentId, label, style, children }: { agentId: string; label: string; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const text = label.replace(/\s+/g, ' ').trim();
  useAgentTarget(agentId && text ? agentId : '', { measure: () => measureNode(ref.current), meta: { label: text.slice(0, 160), kind: 'text' } });
  return <View ref={ref} collapsable={false} style={style}>{children}</View>;
}

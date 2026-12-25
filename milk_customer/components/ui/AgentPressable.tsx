import { forwardRef, useImperativeHandle, useRef, type ComponentRef } from 'react';
import { Pressable, type PressableProps } from 'react-native';
import { measureNode, useAgentTarget, type AgentElementState } from '@/store/agentUiStore';

type PressableInstance = ComponentRef<typeof Pressable>;

export type AgentPressableProps = PressableProps & {
  /** Screen-agent target id; omit to stay unregistered. */
  agentId?: string;
  /** Plain label for the agent (defaults to accessibilityLabel). */
  agentLabel?: string;
  /** 'sensitive' registers measure-only: the agent can point, never press. */
  agentKind?: string;
  agentState?: AgentElementState;
};

/**
 * Pressable that registers itself as a screen-agent target when given an
 * `agentId` (default registration for controls that are not wrapped by a
 * registering parent). The agent presses it through the same onPress a
 * human finger triggers; disabled controls report state.disabled.
 */
export const AgentPressable = forwardRef<PressableInstance, AgentPressableProps>(function AgentPressable(
  { agentId, agentLabel, agentKind, agentState, ...props },
  forwardedRef,
) {
  const ref = useRef<PressableInstance>(null);
  useImperativeHandle(forwardedRef, () => ref.current as PressableInstance);
  const sensitive = agentKind === 'sensitive';
  const disabled = Boolean(props.disabled);
  useAgentTarget(agentId ?? '', {
    measure: () => measureNode(ref.current),
    ...(sensitive || !props.onPress ? {} : { activate: () => { if (!disabled) props.onPress?.(undefined as never); } }),
    meta: {
      label: agentLabel ?? props.accessibilityLabel ?? agentId,
      kind: agentKind ?? 'button',
      state: { ...agentState, ...(disabled ? { disabled: true } : {}) },
    },
  });
  return <Pressable ref={ref} {...props} />;
});

/// <reference types="jest" />
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { AgentActionOverlay } from '../components/connected/AgentActionOverlay';
import { useAgentUiStore } from '../store/agentUiStore';

const mockState = { profile: { userId: 'user-1', name: 'Rakesh', locale: null } };
const mockPathname = { current: '/products' };

jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => (selector ? selector(mockState) : mockState);
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, usePathname: () => mockPathname.current }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

function startRun() {
  useAgentUiStore.setState({
    running: true,
    narration: 'Searching for milk…',
    cursor: { x: 60, y: 80 },
    highlight: { rect: { x: 16, y: 40, width: 160, height: 120 }, label: 'Searching for milk…' },
  });
}

afterEach(async () => {
  cleanup();
  useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
  await act(async () => { await Promise.resolve(); });
});

test('shows plain-language narration and double-tap-to-stop guidance, never metrics', async () => {
  startRun();
  await render(<AgentActionOverlay />);
  expect(screen.getByText('Searching for milk…')).toBeTruthy();
  expect(screen.getByText(/double-tap anywhere to stop/)).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-glow')).toBeTruthy();
  // Horizon-lights: layered soft light strips on all four display edges.
  expect(screen.getByTestId('agent-action-edge-left-34')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-right-34')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-top-34')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-bottom-34')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-left-6')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-right-6')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-top-6')).toBeTruthy();
  expect(screen.getByTestId('agent-action-edge-bottom-6')).toBeTruthy();
  expect(screen.queryByText(/rms:/)).toBeNull();
  expect(screen.queryByText(/\d+s (start|ack|err)/)).toBeNull();
});

test('on the chat screen the catcher is disabled so typing works as usual', async () => {
  mockPathname.current = '/agent';
  try {
    startRun();
    await render(<AgentActionOverlay />);
    expect(screen.getByTestId('agent-action-catcher').props.pointerEvents).toBe('none');
    // Stop button still stops from chat.
    await act(async () => { fireEvent.press(screen.getByTestId('agent-action-stop')); });
    expect(useAgentUiStore.getState().running).toBe(false);
  } finally { mockPathname.current = '/products'; }
});

test('single tap does not stop; double tap anywhere stops the run', async () => {
  startRun();
  await render(<AgentActionOverlay />);
  const catcher = screen.getByTestId('agent-action-catcher');
  await act(async () => { fireEvent.press(catcher); });
  expect(useAgentUiStore.getState().running).toBe(true);
  await act(async () => { fireEvent.press(catcher); });
  expect(useAgentUiStore.getState().running).toBe(false);
});

test('Stop button stops the run immediately', async () => {
  startRun();
  await render(<AgentActionOverlay />);
  await act(async () => { fireEvent.press(screen.getByTestId('agent-action-stop')); });
  expect(useAgentUiStore.getState().running).toBe(false);
});

test('renders nothing when no run is active', async () => {
  await render(<AgentActionOverlay />);
  expect(screen.queryByTestId('agent-action-catcher')).toBeNull();
});

test('a single tap on a NEW run does not stop it (prior double-tap timing is reset)', async () => {
  startRun();
  await render(<AgentActionOverlay />);
  const catcher = screen.getByTestId('agent-action-catcher');
  await act(async () => { fireEvent.press(catcher); });
  await act(async () => { fireEvent.press(catcher); });
  expect(useAgentUiStore.getState().running).toBe(false);
  startRun();
  await act(async () => { await Promise.resolve(); });
  await act(async () => { fireEvent.press(screen.getByTestId('agent-action-catcher')); });
  expect(useAgentUiStore.getState().running).toBe(true);
});

test('focus step fails honestly when the target has no focus implementation', async () => {
  const unregister = useAgentUiStore.getState().registerTarget('no-focus-target', {
    measure: async () => ({ x: 0, y: 0, width: 10, height: 10 }),
  });
  try {
    const report = await useAgentUiStore.getState().runPlan([{ kind: 'focus', target: 'no-focus-target', label: 'Focus' }]);
    expect(report.status).toBe('failed');
  } finally { unregister(); }
});

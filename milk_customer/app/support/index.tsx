import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, AppState, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors } from '@/constants/theme';
import { customerDetailsApi, type AppContentItem, type SupportTicket } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';
import { sendSupportMessage, supportSendError } from '@/src/support/send-message';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { UUID_RE } from '@/src/utils/order-groups';
import { pickLabel, useAgentScrollView } from '@/src/agent/use-agent-scroll';

const dateFn = (v: string) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(d);
};

/** Support ticket row: registers as a screen-agent target while listed. */
function SupportTicketRow({ ticket, onOpen }: { ticket: SupportTicket; onOpen: (ticket: SupportTicket) => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`support.ticket:${ticket.id}`, { measure: () => measureNode(ref.current), activate: () => onOpen(ticket), meta: { label: `Support request ${ticket.category}`, kind: 'button' } });
  return (
    <Pressable ref={ref} onPress={() => onOpen(ticket)} accessibilityRole="button">
      <Card><AppText style={shared.label}>{ticket.category}</AppText><AppText style={shared.muted}>{ticket.status.replaceAll('_', ' ').toLowerCase()} · {dateFn(ticket.created_at)}</AppText></Card>
    </Pressable>
  );
}

export default function SupportListPage() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ orderId?: string }>();
  const profile = useCustomer(s => s.profile);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [text, setText] = useState(() => {
    const oid = typeof params.orderId === 'string' && UUID_RE.test(params.orderId) ? params.orderId : null;
    return oid ? `I need help with order ${oid}. ` : '';
  });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [content, setContent] = useState<AppContentItem[] | null>(null);
  const requestId = useRef(0);
  const sending = useRef(false);
  const messageRef = useRef<ComponentRef<typeof TextInput>>(null);
  const sendRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('support.message', { measure: () => measureNode(messageRef.current), focus: () => messageRef.current?.focus(), setText: (value) => setText(value.slice(0, 2000)), meta: { label: 'Support message box', kind: 'input', value: text } });
  useAgentTarget('support.send', { measure: () => measureNode(sendRef.current), meta: { label: 'Send message button', kind: 'sensitive' } });
  const retryRef = useRef<ComponentRef<typeof View>>(null);

  const contentLocale = profile?.locale === 'hi' || profile?.locale === 'te' ? profile.locale : 'en';
  const fetchContent = useCallback(async () => {
    try {
      const token = await accessToken();
      setContent(await customerDetailsApi.appContent(token, contentLocale));
    } catch { /* keep bundled help copy */ }
  }, [contentLocale]);

  useEffect(() => { void fetchContent(); }, [fetchContent]); // eslint-disable-line
  // App content (customize2 §3E): also re-read on foreground so a running
  // client observes new edits; prior view / bundled copy kept on failure.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => { if (next === 'active') void fetchContent(); });
    return () => { subscription.remove(); };
  }, [fetchContent]);
  const helpItem = content?.find(item => item.slot === 'CUSTOMER_HELP');

  const fetch = useCallback(async () => {
    const id = ++requestId.current;
    setState(s => (s === 'success' ? s : 'loading'));
    try {
      const result = await customerDetailsApi.tickets(await accessToken());
      if (requestId.current === id) { setTickets(result.items); setState('success'); }
    } catch {
      if (requestId.current === id) { setState(s => (s === 'success' ? s : 'error')); setError('Couldn’t load support requests.'); }
    }
  }, []);

  useAgentTarget('support.retry', { measure: () => measureNode(retryRef.current), activate: () => { void fetch(); }, meta: { label: 'Try again button', kind: 'button' } });
  useFocusEffect(useCallback(() => { void fetch(); }, [fetch]));
  const { refreshing, onRefresh } = useRefresh(async () => { await fetchContent(); await fetch(); });

  const send = async () => {
    const body = text.trim();
    if (!body || body.length > 2000 || working || sending.current) return;
    if (!profile?.userId) { setError('Sign in again to contact support.'); return; }
    sending.current = true; setWorking(true); setError(''); setNotice('');
    try {
      await sendSupportMessage(profile.userId, await accessToken(), body, null);
      setText(''); setNotice('Your support request was submitted.');
      void fetch();
    } catch (e) { setError(supportSendError(e)); } finally { sending.current = false; setWorking(false); }
  };

  const agentScroll = useAgentScrollView({ listId: 'support-tickets', items: tickets.map(item => ({ key: item.id, label: pickLabel(item) })), targetIdFor: (key) => `support.ticket:${key}` });
  return (
    <Screen>
      <ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}>
        <PageHeader title="Help and support" sub="Your requests" onBack={() => router.canGoBack() ? router.back() : router.replace('/profile')} />
        {helpItem?.state === 'VISIBLE' ? <Card>{helpItem.title ? <AppText style={shared.label}>{helpItem.title}</AppText> : null}{helpItem.body ? <AppText style={shared.body}>{helpItem.body}</AppText> : null}</Card>
        : helpItem?.state === 'DISABLED' || helpItem?.state === 'INACTIVE' ? null
        : <Card><AppText style={shared.label}>Need help?</AppText><AppText style={shared.muted}>Send a message below and the support team will reply here.</AppText></Card>}
        {!!notice && <AppText accessibilityLiveRegion="polite" style={shared.body}>{notice}</AppText>}
        {!!error && <AppText style={{ color: colors.danger }}>{error}</AppText>}
        {state === 'idle' || state === 'loading' ? <CardListSkeleton count={2} label="Loading support requests" /> : state === 'error' ? <View ref={retryRef}><Button label="Try again" variant="soft" size="sm" onPress={() => void fetch()} /></View> : tickets.length ? tickets.map(t => (
          <SupportTicketRow key={t.id} ticket={t} onOpen={(ticket) => router.push({ pathname: '/support/[ticketId]', params: { ticketId: ticket.id } })} />
        )) : <AppText style={shared.muted}>No support requests yet.</AppText>}
        <Card>
          <AppText style={shared.label}>Start a request</AppText>
          <TextInput ref={messageRef} style={[shared.input, { minHeight: 90, textAlignVertical: 'top', paddingTop: 12 }]} multiline maxLength={2000} placeholder="How can we help?" value={text} onChangeText={setText} accessibilityLabel="Support message" placeholderTextColor="#98866F" />
          <View ref={sendRef}><Button label="Send request" fullWidth onPress={() => void send()} loading={working} disabled={!text.trim()} /></View>
        </Card>
      </ScrollView>
    </Screen>
  );
}

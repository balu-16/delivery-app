import { router } from 'expo-router';
import { useCallback, useEffect, useRef, type ComponentRef } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { PageHeader } from '@/components/connected/PageHeader';
import { Card, ErrorBanner, formatPaise, shared } from '@/components/connected/Shared';
import { CardListSkeleton } from '@/components/animations/Skeleton';
import { colors } from '@/constants/theme';
import { useCustomer } from '@/src/store/customer';
import { useRefresh } from '@/hooks/useRefresh';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { useAgentScrollView } from '@/src/agent/use-agent-scroll';
import { AgentInfo } from '@/components/ui/AgentInfo';

export default function WalletPage() {
  const insets = useSafeAreaInsets();
  const agentScroll = useAgentScrollView();
  const wallet = useCustomer(s => s.wallet);
  const ledger = useCustomer(s => s.ledger);
  const accountLoad = useCustomer(s => s.accountLoad);
  const loadWallet = useCustomer(s => s.loadWallet);
  const loadLedger = useCustomer(s => s.loadLedger);

  useEffect(() => { void loadWallet(); void loadLedger(); }, [loadWallet, loadLedger]);
  const retryBalanceRef = useRef<ComponentRef<typeof View>>(null);
  const retryActivityRef = useRef<ComponentRef<typeof View>>(null);
  useAgentTarget('wallet.retry-balance', { measure: () => measureNode(retryBalanceRef.current), activate: () => { void loadWallet(); }, meta: { label: 'Try again loading wallet balance button', kind: 'button' } });
  useAgentTarget('wallet.retry-activity', { measure: () => measureNode(retryActivityRef.current), activate: () => { void loadLedger(); }, meta: { label: 'Try again loading wallet activity button', kind: 'button' } });
  const { refreshing, onRefresh } = useRefresh(async () => { await Promise.allSettled([loadWallet(), loadLedger()]); });

  return (
    <Screen>
      <ScrollView {...agentScroll.props} contentContainerStyle={[shared.scroll, { paddingTop: insets.top + 12, flexGrow: 1 }]} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.green} />}>
        <PageHeader title="Wallet" sub="Cash and promotional balances" onBack={() => router.canGoBack() ? router.back() : router.replace('/profile')} />
        <ErrorBanner />
        {accountLoad.wallet === 'idle' || accountLoad.wallet === 'loading' ? (
          <CardListSkeleton count={1} label="Loading wallet balance" />
        ) : accountLoad.wallet === 'error' ? (
          <Card><AgentInfo agentId="wallet.status" label="Couldn’t load your wallet."><AppText style={shared.muted}>Couldn’t load your wallet.</AppText></AgentInfo><View ref={retryBalanceRef}><Button label="Try again" size="sm" variant="soft" onPress={() => void loadWallet()} /></View></Card>
        ) : (
          <Card>
            <AgentInfo agentId="wallet.balance" label={wallet ? `Wallet: cash balance ${formatPaise(wallet.cashPaise)}, promotional balance ${formatPaise(wallet.promoPaise)}` : ''}><AppText style={shared.label}>Cash balance {wallet ? formatPaise(wallet.cashPaise) : '—'}</AppText></AgentInfo>
            <AppText style={shared.label}>Promotional balance {wallet ? formatPaise(wallet.promoPaise) : '—'}</AppText>
          </Card>
        )}
        <AppText style={shared.label}>Recent activity</AppText>
        {accountLoad.ledger === 'idle' || accountLoad.ledger === 'loading' ? (
          <CardListSkeleton count={2} label="Loading wallet activity" />
        ) : accountLoad.ledger === 'error' ? (
          <Card><AppText style={shared.muted}>Couldn’t load wallet activity.</AppText><View ref={retryActivityRef}><Button label="Try again" size="sm" variant="soft" onPress={() => void loadLedger()} /></View></Card>
        ) : ledger.length ? (
          ledger.map(item => (
            <Card key={item.id} style={styles.lineCard}>
              <AppText style={shared.body}>{item.reason.replaceAll('_', ' ').toLowerCase()}</AppText>
              <AppText style={shared.muted}>{item.createdAt ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(item.createdAt)) : ''} · {item.bucket}</AppText>
              <AppText style={shared.label}>{formatPaise(item.deltaPaise)}</AppText>
            </Card>
          ))
        ) : (
          <AppText style={shared.muted}>No activity to show.</AppText>
        )}
      </ScrollView>
    </Screen>
  );
}
const styles = StyleSheet.create({ lineCard: { gap: 4 } });

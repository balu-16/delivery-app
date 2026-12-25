import {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
  Poppins_800ExtraBold,
  useFonts,
} from '@expo-google-fonts/poppins';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { FlyToCartProvider } from '@/components/animations/FlyToCart';
import { PushCoordinator } from '@/components/connected/PushNotifications';
import { DialogHost } from '@/components/ui/DialogHost';
import { PermissionPromptHost } from '@/components/ui/PermissionPromptHost';
import { colors } from '@/constants/theme';
import { installAgentEvalHooks } from '@/src/agent/dev-eval-hooks';

export { ErrorBoundary } from 'expo-router';

void SplashScreen.preventAutoHideAsync();
// Development web build only (agent comparison harness); no-op elsewhere.
installAgentEvalHooks();

export default function RootLayout() {
  const [googleFontsLoaded, googleFontsError] = useFonts({
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
    Poppins_800ExtraBold,
  });

  const loaded = googleFontsLoaded;
  const error = googleFontsError;

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) void SplashScreen.hideAsync();
  }, [loaded]);

  if (!loaded) return null;

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <KeyboardProvider preserveEdgeToEdge>
        <FlyToCartProvider>
          <PushCoordinator />
          <PermissionPromptHost />
          <DialogHost />
          <StatusBar style="dark" />
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.background },
              animation: 'fade_from_bottom',
            }}
          >
            <Stack.Screen name="index" options={{ animation: 'fade' }} />
            <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
            <Stack.Screen
              name="product/[id]"
              options={{ animation: 'slide_from_right', gestureEnabled: true }}
            />
            <Stack.Screen name="orders/[orderId]" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="addresses" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="addresses/new" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="addresses/[addressId]/edit" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="addresses/[addressId]/location" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="wallet" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="notifications" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="referrals" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="support" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="support/[ticketId]" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
            <Stack.Screen name="chat-history" options={{ animation: 'slide_from_right', gestureEnabled: true }} />
          </Stack>
        </FlyToCartProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

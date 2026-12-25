import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Linking, Pressable, RefreshControl, StyleSheet, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { colors, fonts } from '@/constants/theme';
import { useRefresh } from '@/hooks/useRefresh';
import { ApiError } from '@/src/api/client';
import { requestMessage } from '@/src/api/messages';
import { customerPlacesApi, type PlaceSuggestion } from '@/src/api/customer';
import { accessToken } from '@/src/auth/session';
import { useCustomer } from '@/src/store/customer';
import { measureNode, useAgentTarget } from '@/store/agentUiStore';
import { confirmPermission } from '@/src/permissions/permission-prompt';
import { addressErrors, type AddressErrors, type AddressField } from '@/src/utils/address-validation';
import { indianPhoneE164, indianPhoneInput } from '@/src/utils/indian-phone';
import { Card, shared } from './Shared';
import { ORDER_CONFIRMATION_WAIT } from '@/src/store/checkout-recovery';

/** Saved-address card: registers as a screen-agent target while listed. */
function SavedAddressCard({ addressId, line1, subText, selected, locationNeeded, active, onChoose }: { addressId: string; line1: string; subText: string; selected: boolean; locationNeeded: boolean; active: boolean; onChoose: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(active ? `address-panel.card:${addressId}` : '', { measure: () => measureNode(ref.current), activate: onChoose, meta: { label: `Saved address ${line1}`, kind: 'button' }, overlay: true });
  return <Pressable ref={ref} onPress={onChoose} accessibilityRole="button" accessibilityLabel={line1}><Card><AppText style={shared.label}>{line1} {selected ? '✓' : ''}</AppText><AppText style={shared.muted}>{subText}</AppText>{locationNeeded && <AppText style={styles.error}>Location needed · Tap to confirm</AppText>}</Card></Pressable>;
}

/** Place-search suggestion row: registers as a screen-agent target. */
function PlaceSuggestionRow({ suggestionId, description, onChoose }: { suggestionId: string; description: string; onChoose: () => void }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useAgentTarget(`address-panel.suggestion:${suggestionId}`, { measure: () => measureNode(ref.current), activate: onChoose, meta: { label: `Select place ${description}`, kind: 'button' }, overlay: true });
  return <Pressable ref={ref} onPress={onChoose} accessibilityRole="button" accessibilityLabel={`Select ${description}`}><AppText style={shared.body}>{description}</AppText></Pressable>;
}

export function AddressPanel({ visible, onClose, seed, onAddressSaved, onLocationConfirmed }: { visible: boolean; onClose: () => void; onAddressSaved?: (addressId: string) => void; onLocationConfirmed?: (addressId: string) => void; seed?: { addressId?: string; line1?: string; line2?: string; pincode?: string; phone?: string; contact?: string; focus?: 'line1' | 'pincode' | 'phone'; add?: boolean } }) {
  const addresses = useCustomer(state => state.addresses);
  const selectedAddress = useCustomer(state => state.selectedAddress);
  const locationRequired = useCustomer(state => state.locationRequired);
  const profile = useCustomer(state => state.profile);
  const chooseAddress = useCustomer(state => state.chooseAddress);
  const addAddress = useCustomer(state => state.addAddress);
  const confirmAddressLocation = useCustomer(state => state.confirmAddressLocation);
  const refreshAddresses = useCustomer(state => state.refreshAddresses);
  const refreshDeliverySettings = useCustomer(state => state.refreshDeliverySettings);
  const checkoutPhase = useCustomer(state => state.checkoutPhase);
  const addressBusy = useCustomer(state => state.addressBusy);
  const busy = addressBusy || checkoutPhase === 'placing' || checkoutPhase === 'checking' || checkoutPhase === 'uncertain';
  const locationRequiredRef = useRef(locationRequired);
  useEffect(() => { locationRequiredRef.current = locationRequired; }, [locationRequired]);
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [line1, setLine1] = useState(''), [line2, setLine2] = useState(''), [pincode, setPincode] = useState(''), [contact, setContact] = useState(''), [phone, setPhone] = useState('');
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null), [deviceLocation, setDeviceLocation] = useState('');
  const [selectedPlace, setSelectedPlace] = useState('');
  const [errors, setErrors] = useState<AddressErrors>({}), [error, setError] = useState('');
  const [locating, setLocating] = useState(false);
  const [notice, setNotice] = useState('');
  const [searchQuery, setSearchQuery] = useState(''), [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle');
  const [searchError, setSearchError] = useState(''), [hasSearched, setHasSearched] = useState(false);
  const [detailsPending, setDetailsPending] = useState(false), [detailsError, setDetailsError] = useState('');
  const [selectedPincode, setSelectedPincode] = useState<string | null>(null);
  const userIdRef = useRef(profile?.userId);
  const visibleRef = useRef(visible);
  const addingRef = useRef(adding);
  const queryRef = useRef(searchQuery);
  const searchSeqRef = useRef(0);
  const selectionSeqRef = useRef(0);
  const locationSeqRef = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const autocompleteCtlRef = useRef<AbortController | null>(null);
  const detailsCtlRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (userIdRef.current === profile?.userId) return;
    userIdRef.current = profile?.userId;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    autocompleteCtlRef.current?.abort(); detailsCtlRef.current?.abort();
    searchSeqRef.current += 1; selectionSeqRef.current += 1; locationSeqRef.current += 1;
    selectedIdRef.current = null;
    setAdding(false); setConfirming(null); setSearchQuery(''); setSuggestions([]); setSearchState('idle');
    setHasSearched(false); setDetailsError(''); setDetailsPending(false); setSearchError('');
    setLine1(''); setLine2(''); setPincode(''); setContact(''); setPhone('');
    setSelectedPincode(null); setSelectedPlace(''); setPoint(null); setDeviceLocation(''); setLocating(false);
    setErrors({}); setError(''); setNotice('');
  }, [profile?.userId]);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  useEffect(() => { addingRef.current = adding; }, [adding]);
  useEffect(() => { queryRef.current = searchQuery; }, [searchQuery]);
  useEffect(() => {
    locationSeqRef.current += 1;
    setPoint(null); setDeviceLocation(''); setLocating(false);
  }, [visible, adding, confirming]);
  useEffect(() => {
    if (visible && adding) return;
    if (debounceRef.current) { clearTimeout(debounceRef.current); debounceRef.current = null; }
    autocompleteCtlRef.current?.abort(); autocompleteCtlRef.current = null;
    detailsCtlRef.current?.abort(); detailsCtlRef.current = null;
    searchSeqRef.current += 1; selectionSeqRef.current += 1; selectedIdRef.current = null;
    setSuggestions([]); setSearchState('idle'); setDetailsPending(false);
  }, [visible, adding]);
  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    autocompleteCtlRef.current?.abort(); detailsCtlRef.current?.abort();
    locationSeqRef.current += 1;
  }, []);
  const isAbort = (cause: unknown) => cause instanceof Error && cause.name === 'AbortError';
  const runSearch = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (query.length < 3) { setSuggestions([]); setSearchState('idle'); setSearchError(''); return; }
    const seq = ++searchSeqRef.current;
    const userId = userIdRef.current;
    autocompleteCtlRef.current?.abort();
    const ctl = new AbortController();
    autocompleteCtlRef.current = ctl;
    setSearchState('loading'); setSearchError('');
    try {
      const token = await accessToken();
      if (ctl.signal.aborted || useCustomer.getState().profile?.userId !== userId) return;
      const result = await customerPlacesApi.autocomplete(token, query, ctl.signal);
      if (ctl.signal.aborted || seq !== searchSeqRef.current || queryRef.current.trim() !== query) return;
      if (!visibleRef.current || !addingRef.current || useCustomer.getState().profile?.userId !== userId) return;
      const list = (result ?? []).slice(0, 5);
      setSuggestions(list); setHasSearched(true);
      setSearchState(list.length === 0 ? 'empty' : 'ready');
    } catch (cause) {
      if (ctl.signal.aborted || isAbort(cause) || seq !== searchSeqRef.current) return;
      if (!visibleRef.current || !addingRef.current || useCustomer.getState().profile?.userId !== userId) return;
      setSuggestions([]); setHasSearched(true); setSearchState('error');
      setSearchError(cause instanceof ApiError && (cause.status === 401 || cause.status === 403) ? 'Sign in again to continue.' : 'Address search unavailable. Enter it manually.');
    }
  };
  const onSearchChange = (value: string) => {
    queryRef.current = value;
    setSearchQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    autocompleteCtlRef.current?.abort(); autocompleteCtlRef.current = null;
    searchSeqRef.current += 1;
    detailsCtlRef.current?.abort(); detailsCtlRef.current = null;
    selectionSeqRef.current += 1; selectedIdRef.current = null;
    setDetailsPending(false); setDetailsError(''); setSelectedPlace(''); setSelectedPincode(null);
    setSuggestions([]); setSearchState('idle'); setSearchError('');
    if (value.trim().length < 3) { setSuggestions([]); setSearchState('idle'); setSearchError(''); return; }
    debounceRef.current = setTimeout(() => void runSearch(value), 300);
  };
  const selectSuggestion = (suggestion: PlaceSuggestion) => {
    const seq = ++selectionSeqRef.current;
    const userId = userIdRef.current;
    const id = suggestion.id;
    selectedIdRef.current = id;
    detailsCtlRef.current?.abort();
    const ctl = new AbortController();
    detailsCtlRef.current = ctl;
    setDetailsPending(true); setDetailsError('');
    void (async () => {
      try {
        const token = await accessToken();
        if (ctl.signal.aborted || useCustomer.getState().profile?.userId !== userId) return;
        const details = await customerPlacesApi.details(token, id, ctl.signal);
        if (ctl.signal.aborted || seq !== selectionSeqRef.current || selectedIdRef.current !== id) return;
        if (!visibleRef.current || !addingRef.current || useCustomer.getState().profile?.userId !== userId) return;
        const location = details?.location;
        if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)) { setDetailsError('That place is unavailable. Choose another result.'); return; }
        const description = details.description || suggestion.description;
        setSelectedPlace(description);
        const pin = typeof details.pincode === 'string' && /^\d{6}$/.test(details.pincode) ? details.pincode : null;
        setSelectedPincode(pin);
        setLine2(previous => previous.trim() === '' && description.length > 0 && description.length <= 200 ? description : previous);
        if (pin) setPincode(previous => previous.trim() === '' ? pin : previous);
      } catch (cause) {
        if (ctl.signal.aborted || isAbort(cause) || seq !== selectionSeqRef.current || selectedIdRef.current !== id) return;
        if (!visibleRef.current || !addingRef.current || useCustomer.getState().profile?.userId !== userId) return;
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setDetailsError('Sign in again to continue.');
        else if (cause instanceof ApiError && (cause.status === 404 || cause.code === 'PLACE_NOT_FOUND')) setDetailsError('That place is unavailable. Choose another result.');
        else setDetailsError('Address search unavailable. Enter it manually.');
      } finally {
        if (seq === selectionSeqRef.current && visibleRef.current && addingRef.current && useCustomer.getState().profile?.userId === userId) setDetailsPending(false);
      }
    })();
  };
  useEffect(() => {
    if (!visible) return;
    void refreshAddresses().catch(() => setError('Couldn’t refresh saved addresses.'));
    void refreshDeliverySettings().catch(() => setError('Couldn’t check delivery settings.'));
    setConfirming(locationRequiredRef.current ? seed?.addressId ?? null : null);
    if (seed?.line1) setLine1(seed.line1);
    if (seed?.line2) setLine2(seed.line2);
    if (seed?.pincode) setPincode(seed.pincode);
    if (seed?.phone) setPhone(seed.phone);
    if (seed?.contact) setContact(seed.contact);
    if (seed?.line1 || seed?.pincode || seed?.focus || seed?.add) setAdding(true);
    if (seed?.focus === 'phone') setErrors({ phone: 'Enter the 10-digit mobile number. +91 is added for you.' });
    if (seed?.focus === 'pincode') setErrors({ pincode: 'Enter the 6-digit pincode.' });
    if (seed?.focus === 'line1') setErrors({ line1: 'Enter the street address.' });
  }, [visible, seed, refreshAddresses, refreshDeliverySettings]);
  const clearField = (field: AddressField) => setErrors(previous => ({ ...previous, [field]: undefined }));
  const contactRef = useRef<ComponentRef<typeof TextInput>>(null);
  const line1Ref = useRef<ComponentRef<typeof TextInput>>(null);
  const line2Ref = useRef<ComponentRef<typeof TextInput>>(null);
  const pincodeRef = useRef<ComponentRef<typeof TextInput>>(null);
  const phoneRef = useRef<ComponentRef<typeof TextInput>>(null);
  const saveRef = useRef<ComponentRef<typeof View>>(null);
  const addNewRef = useRef<ComponentRef<typeof View>>(null);
  const placeSearchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const useLocRef = useRef<ComponentRef<typeof View>>(null);
  const confirmLocRef = useRef<ComponentRef<typeof View>>(null);
  const confirmLocationRef = useRef<ComponentRef<typeof View>>(null);
  const notNowRef = useRef<ComponentRef<typeof View>>(null);
  const searchRetryRef = useRef<ComponentRef<typeof View>>(null);
  const cancelRef = useRef<ComponentRef<typeof View>>(null);
  const gotItRef = useRef<ComponentRef<typeof View>>(null);
  const openSettingsRef = useRef<ComponentRef<typeof Pressable>>(null);
  const privacyLinkRef = useRef<ComponentRef<typeof Pressable>>(null);
  const panelActive = visible && adding;
  useAgentTarget(panelActive ? 'address-panel.contact' : '', { measure: () => measureNode(contactRef.current), focus: () => contactRef.current?.focus(), setText: (value) => { setContact(value.slice(0, 120)); clearField('contact'); }, meta: { label: 'Contact name field', kind: 'input', value: contact }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.line1' : '', { measure: () => measureNode(line1Ref.current), focus: () => line1Ref.current?.focus(), setText: (value) => { setLine1(value.slice(0, 200)); clearField('line1'); }, meta: { label: 'Address line 1 field', kind: 'input', value: line1 }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.line2' : '', { measure: () => measureNode(line2Ref.current), focus: () => line2Ref.current?.focus(), setText: (value) => { setLine2(value.slice(0, 200)); clearField('line2'); }, meta: { label: 'Address line 2 field', kind: 'input', value: line2 }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.pincode' : '', { measure: () => measureNode(pincodeRef.current), focus: () => pincodeRef.current?.focus(), setText: (value) => { setPincode(value.slice(0, 6)); clearField('pincode'); }, meta: { label: 'PIN code field', kind: 'input', value: pincode }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.phone' : '', { measure: () => measureNode(phoneRef.current), focus: () => phoneRef.current?.focus(), setText: (value) => { setPhone(indianPhoneInput(value.slice(0, 15))); clearField('phone'); }, meta: { label: 'Phone number field', kind: 'input', value: phone }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.save' : '', { measure: () => measureNode(saveRef.current), meta: { label: 'Save address button', kind: 'sensitive' }, overlay: true });
  useAgentTarget(visible && !adding ? 'address-panel.add-new' : '', { measure: () => measureNode(addNewRef.current), activate: () => setAdding(true), meta: { label: 'Add new address button', kind: 'button' }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.place-search' : '', { measure: () => measureNode(placeSearchRef.current), focus: () => placeSearchRef.current?.focus(), setText: (v) => onSearchChange(v.slice(0, 200)), submit: () => runSearch(searchQuery), meta: { label: 'Search places box', kind: 'input', value: searchQuery }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.use-location' : '', { measure: () => measureNode(useLocRef.current), activate: () => { if (!locating) void locate(); }, meta: { label: 'Use current location button', kind: 'button' }, overlay: true });
  useAgentTarget(visible && confirming && !adding ? 'address-panel.confirm-use-location' : '', { measure: () => measureNode(confirmLocRef.current), activate: () => { if (!locating) void locate(); }, meta: { label: 'Use current location button', kind: 'button' }, overlay: true });
  // SENSITIVE: confirming a location commits it — measure only, a human taps it (mirrors location-confirm.confirm).
  useAgentTarget(visible && confirming && !adding ? 'address-panel.confirm-location' : '', { measure: () => measureNode(confirmLocationRef.current), meta: { label: 'Confirm location button', kind: 'sensitive' }, overlay: true });
  useAgentTarget(visible && confirming && !adding ? 'address-panel.not-now' : '', { measure: () => measureNode(notNowRef.current), activate: () => { setConfirming(null); setPoint(null); setNotice(''); setError(''); onClose(); }, meta: { label: 'Not now button', kind: 'button' }, overlay: true });
  useAgentTarget(panelActive && searchState === 'error' ? 'address-panel.search-retry' : '', { measure: () => measureNode(searchRetryRef.current), activate: () => void runSearch(searchQuery), meta: { label: 'Retry address search button', kind: 'button' }, overlay: true });
  useAgentTarget(panelActive ? 'address-panel.cancel' : '', { measure: () => measureNode(cancelRef.current), activate: () => { setAdding(false); setErrors({}); setError(''); }, meta: { label: 'Cancel button', kind: 'button' }, overlay: true });
  useAgentTarget(visible && !adding && !confirming && !!notice ? 'address-panel.got-it' : '', { measure: () => measureNode(gotItRef.current), activate: () => { setNotice(''); onClose(); }, meta: { label: 'Got it button', kind: 'button' }, overlay: true });
  useAgentTarget(visible && Object.values(errors).some(message => message?.startsWith('Allow location')) ? 'address-panel.open-settings' : '', { measure: () => measureNode(openSettingsRef.current), activate: () => { void Linking.openSettings().catch(() => undefined); }, meta: { label: 'Open settings to allow location button', kind: 'button' }, overlay: true });
  useAgentTarget(panelActive && !hasSearched ? 'address-panel.privacy-link' : '', { measure: () => measureNode(privacyLinkRef.current), activate: () => void Linking.openURL('https://maps.olakrutrim.com/legal/platform-privacy-policy').catch(() => undefined), meta: { label: 'Ola privacy notice link', kind: 'button' }, overlay: true });
  const fieldError = (field: AddressField) => errors[field] ? <View><AppText accessibilityLiveRegion="polite" style={styles.error}>{errors[field]}</AppText>{errors[field]?.startsWith('Allow location') ? <Pressable ref={openSettingsRef} accessibilityRole="button" accessibilityLabel="Open settings to allow location" onPress={() => { void Linking.openSettings().catch(() => undefined); }}><AppText style={styles.settingsLink}>Open Settings</AppText></Pressable> : null}</View> : null;
  const savedRefresh = useRefresh(async () => {
    const userId = profile?.userId;
    try { await refreshAddresses(); }
    catch { if (visibleRef.current && useCustomer.getState().profile?.userId === userId) setError('Couldn’t refresh saved addresses.'); }
  });
  const locate = async () => {
    const seq = ++locationSeqRef.current;
    const userId = profile?.userId;
    const current = () => seq === locationSeqRef.current && visibleRef.current && useCustomer.getState().profile?.userId === userId;
    setError(''); clearField('location'); setLocating(true);
    try {
      // One-line explainer, then the SYSTEM dialog (store guidance).
      // If permanently denied, the catch below offers Open Settings.
      const explainerOk = await confirmPermission({ title: 'Use your location', message: 'DairyDirect uses your location only to confirm this delivery address. It is never sold or used for ads.', allowLabel: 'Continue', declineLabel: 'Not now', icon: 'locate-outline' });
      if (!explainerOk || !current()) return;
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!current()) return;
      if (permission.status !== 'granted') throw new Error('Allow location access in your phone settings, then try again.');
      const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      if (!current()) return;
      setPoint({ lat: location.coords.latitude, lng: location.coords.longitude });
      setDeviceLocation(`Current location${location.coords.accuracy ? ` (about ${Math.round(location.coords.accuracy)} m accuracy)` : ''}`);
    } catch (cause) {
      if (!current()) return;
      setPoint(null); setDeviceLocation('');
      setErrors(previous => ({ ...previous, location: cause instanceof Error && cause.message.startsWith('Allow location') ? cause.message : 'Couldn’t get your location. Check GPS and try again.' }));
    } finally { if (current()) setLocating(false); }
  };
  const save = async () => {
    const nextErrors = addressErrors({ line1, line2, pincode, contact, phone, point });
    setErrors(nextErrors); setError('');
    const contactPhone = indianPhoneE164(phone);
    if (Object.keys(nextErrors).length || !contactPhone) return;
    try {
      const result = await addAddress({ line1: line1.trim(), ...(line2.trim() ? { line2: line2.trim() } : {}), pincode, contactName: contact.trim(), contactPhone, ...(point ?? {}) });
      onAddressSaved?.(result.id);
      setAdding(false); setLine1(''); setLine2(''); setPincode(''); setContact(''); setPhone(''); setPoint(null); setSelectedPlace('');
      setSearchQuery(''); setSuggestions([]); setSearchState('idle'); setSearchError(''); setHasSearched(false); setDetailsError(''); setDetailsPending(false); setSelectedPincode(null);
      if (result.locationNeeded) { setNotice('Address saved. When you are at this address, confirm your location to check delivery and order.'); setConfirming(result.id); return; }
      onLocationConfirmed?.(result.id);
      const warnings = [result.needsConfirmation ? 'The entered address differs from the selected location. Check the pin and address carefully.' : result.degraded ? 'The address could not be independently verified. Check your selected location carefully.' : '', result.temporarilyUnavailable ? 'Delivery is temporarily unavailable at this address.' : ''].filter(Boolean);
      if (warnings.length) setNotice(`Address saved. ${warnings.join(' ')}`); else onClose();
    } catch (cause) {
      if (cause instanceof Error && cause.message === ORDER_CONFIRMATION_WAIT) setError(ORDER_CONFIRMATION_WAIT);
      else if (cause instanceof ApiError && cause.code === 'INVALID_PINCODE') setErrors(previous => ({ ...previous, pincode: 'Enter a six-digit PIN code.' }));
      else if (cause instanceof ApiError && cause.code === 'INVALID_CONTACT_PHONE') setErrors(previous => ({ ...previous, phone: 'Enter a valid 10-digit Indian phone number.' }));
      else if (cause instanceof ApiError && cause.code === 'INVALID_COORDINATES') setErrors(previous => ({ ...previous, location: 'Select your current location again.' }));
      else if (cause instanceof ApiError && cause.code === 'ADDRESS_LIMIT_REACHED') setError('You have reached the saved address limit. Contact support to update an address.');
      else if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setError(requestMessage(cause, 'save this address'));
      else if (cause instanceof ApiError && cause.code === 'INVALID_ADDRESS') setError('Check your house and street and contact name.');
      else if (cause instanceof Error && cause.message.includes('outside')) setErrors(previous => ({ ...previous, location: 'This location is outside our current delivery area.' }));
      else if (cause instanceof Error && cause.message.startsWith('Couldn’t check delivery coverage.')) setError(cause.message);
      else setError(`${requestMessage(cause, 'save this address')} Check your saved addresses before retrying.`);
    }
  };
  const confirmLocation = async () => {
    if (!confirming || !point) { setError('When you are at this address, tap Use current location first.'); return; }
    setError('');
    try {
      const result = await confirmAddressLocation(confirming, point);
      const id = confirming;
      setConfirming(null); setPoint(null); setSelectedPlace(''); setNotice('');
      if (result.temporarilyUnavailable) setNotice('Delivery isn’t available here.');
      else if (result.needsConfirmation) {onLocationConfirmed?.(id);setNotice('Location saved, but it does not appear to match the written address. Please check both carefully before ordering.');}
      else if (result.degraded) {onLocationConfirmed?.(id);setNotice('Location saved. Map verification is not available yet, so please check your written address before ordering.');}
      else { onLocationConfirmed?.(id); onClose(); }
    } catch (cause) {
      if (cause instanceof Error && cause.message === ORDER_CONFIRMATION_WAIT) setError(ORDER_CONFIRMATION_WAIT);
      else setError(cause instanceof Error && cause.message.includes('outside') ? 'We do not deliver to this location yet. Choose another address or contact support.' : 'Couldn’t confirm this location.');
    }
  };
  return <BottomSheet visible={visible} onClose={onClose} agentCloseId="address-panel.close" title="Delivery address" subtitle="Choose a saved address or add a new one." keyboardAware={adding} refreshControl={adding ? undefined : <RefreshControl refreshing={savedRefresh.refreshing} onRefresh={() => void savedRefresh.onRefresh()} tintColor={colors.green} />}>
    {confirming && !adding ? <View style={{gap:10}}>
      {!!notice && <AppText accessibilityLiveRegion="polite" style={shared.body}>{notice}</AppText>}
      <AppText style={shared.label}>{addresses.find(item => item.id === confirming)?.line1 ?? 'Saved address'}</AppText>
      <AppText style={shared.body}>When you are at this address, tap Use current location. This lets us check if we can deliver there.</AppText>
      <AppText style={shared.muted}>We use Ola Maps to check the address against your location.</AppText>
      <View ref={confirmLocRef}><Button label="Use current location" icon="locate-outline" variant="soft" loading={locating} onPress={() => void locate()} /></View>
      {!!deviceLocation && <AppText style={shared.muted}>Selected: {deviceLocation}</AppText>}
      {fieldError('location')}
      {!!error && <AppText accessibilityLiveRegion="polite" style={styles.error}>{error}</AppText>}
      <View ref={confirmLocationRef}><Button label="Confirm location" fullWidth disabled={!point || busy || locating} loading={busy} onPress={() => void confirmLocation()} /></View>
      <View ref={notNowRef}><Button label="Not now" variant="soft" fullWidth onPress={() => {setConfirming(null);setPoint(null);setNotice('');setError('');onClose();}} /></View>
    </View> : adding ? <View style={{ gap: 9 }}>
      <TextInput ref={placeSearchRef} style={[shared.input]} placeholder="Search a place or landmark" value={searchQuery} onChangeText={onSearchChange} maxLength={200} accessibilityLabel="Search a place or landmark" returnKeyType="search" onSubmitEditing={() => void runSearch(searchQuery)} placeholderTextColor="#98866F" />
      {!hasSearched && <View style={{ gap: 4 }}>
        <AppText style={shared.muted}>Location search by Ola Maps. Your search and the place you choose are shared with Ola Maps to show results.</AppText>
        <Pressable ref={privacyLinkRef} onPress={() => void Linking.openURL('https://maps.olakrutrim.com/legal/platform-privacy-policy').catch(() => undefined)} accessibilityRole="link" accessibilityLabel="Ola privacy notice"><AppText style={shared.muted}>Ola privacy notice</AppText></Pressable>
      </View>}
      {searchState === 'loading' && <View style={styles.searchStatus}><ActivityIndicator size="small" color={colors.green} /><AppText accessibilityLiveRegion="polite" style={shared.muted}>Searching…</AppText></View>}
      {searchState === 'empty' && <AppText style={shared.muted}>No places found. Try a nearby landmark.</AppText>}
      {searchState === 'error' && <View style={{ gap: 4 }}>
        <AppText style={shared.body}>{searchError}</AppText>
        <View ref={searchRetryRef}><Button label="Retry" size="sm" variant="soft" onPress={() => void runSearch(searchQuery)} /></View>
      </View>}
      {suggestions.map(suggestion => <PlaceSuggestionRow key={suggestion.id} suggestionId={suggestion.id} description={suggestion.description} onChoose={() => selectSuggestion(suggestion)} />)}
      {detailsPending && <View style={styles.searchStatus}><ActivityIndicator size="small" color={colors.green} /><AppText accessibilityLiveRegion="polite" style={shared.muted}>Loading place…</AppText></View>}
      {!!detailsError && <AppText style={shared.body}>{detailsError}</AppText>}
      <View ref={useLocRef}><Button size="sm" label="Use current location" icon="locate-outline" variant="soft" loading={locating} onPress={() => void locate()} /></View>
      <AppText style={shared.muted}>{locationRequired ? 'You can save the address now and confirm its location later. To order, confirm your location while you are at the delivery address.' : 'We check delivery using your PIN code. You can also share your location for your delivery partner.'}</AppText>
      {!!selectedPlace && <AppText style={shared.muted}>Selected: {selectedPlace}</AppText>}
      {!!deviceLocation && <AppText style={shared.muted}>{deviceLocation}</AppText>}
      {fieldError('location')}
      <TextInput ref={line1Ref} style={[shared.input, errors.line1 && styles.invalid]} placeholder="House and street" value={line1} onChangeText={value => { setLine1(value); clearField('line1'); }} maxLength={200} accessibilityLabel="House and street" placeholderTextColor="#98866F" />
      {fieldError('line1')}
      <TextInput ref={line2Ref} style={[shared.input, errors.line2 && styles.invalid]} placeholder="Area and landmark (optional)" value={line2} onChangeText={value => { setLine2(value); clearField('line2'); }} maxLength={200} accessibilityLabel="Area and landmark" placeholderTextColor="#98866F" />
      {fieldError('line2')}
      <TextInput ref={pincodeRef} style={[shared.input, errors.pincode && styles.invalid]} placeholder="PIN code" value={pincode} onChangeText={value => { setPincode(value); clearField('pincode'); }} keyboardType="number-pad" maxLength={6} accessibilityLabel="PIN code" placeholderTextColor="#98866F" />
      {fieldError('pincode')}
      {!!selectedPincode && pincode.trim() !== '' && pincode.trim() !== selectedPincode && <AppText style={shared.body}>Check the PIN code for this address.</AppText>}
      <TextInput ref={contactRef} style={[shared.input, errors.contact && styles.invalid]} placeholder="Contact name" value={contact} onChangeText={value => { setContact(value); clearField('contact'); }} maxLength={120} accessibilityLabel="Contact name" placeholderTextColor="#98866F" />
      {fieldError('contact')}
      <View style={[shared.input, styles.phoneRow, errors.phone && styles.invalid]}><AppText style={styles.prefix}>+91</AppText><TextInput ref={phoneRef} style={styles.phoneInput} placeholder="10-digit phone number" value={phone} onChangeText={value => { setPhone(indianPhoneInput(value)); clearField('phone'); }} keyboardType="phone-pad" autoComplete="tel-national" accessibilityLabel="Contact phone" placeholderTextColor="#98866F" /></View>
      {fieldError('phone')}
      {!!error && <AppText accessibilityLiveRegion="polite" style={styles.error}>{error}</AppText>}
      <View ref={saveRef}><Button label="Save address" fullWidth onPress={() => void save()} disabled={busy || locating} loading={busy} /></View>
      <View ref={cancelRef}><Button label="Cancel" fullWidth variant="soft" onPress={() => { setAdding(false); setErrors({}); setError(''); }} /></View>
    </View> : <View style={{ gap: 10 }}>
      {!!notice && <Card><AppText style={shared.body}>{notice}</AppText><View ref={gotItRef}><Button label="Got it" size="sm" variant="soft" onPress={() => { setNotice(''); onClose(); }} /></View></Card>}
      {!!error && <AppText accessibilityLiveRegion="polite" style={styles.error}>{error}</AppText>}
      {addresses.length === 0 ? <AppText style={shared.muted}>Add an address to see products available near you.</AppText> : addresses.map(address => <SavedAddressCard key={address.id} addressId={address.id} line1={address.line1} subText={[address.line2, address.pincode].filter(Boolean).join(', ')} selected={selectedAddress === address.id} locationNeeded={locationRequired && !address.point} active={visible} onChoose={() => {if (locationRequired && !address.point) {setConfirming(address.id);onAddressSaved?.(address.id);setError('');setNotice('');} else void chooseAddress(address.id).then(() => {onLocationConfirmed?.(address.id);onClose();}).catch(() => setError(busy ? ORDER_CONFIRMATION_WAIT : 'Couldn’t select this address.'));}} />)}
      <View ref={addNewRef}><Button label="Add address" variant="soft" fullWidth icon="add" onPress={() => setAdding(true)} /></View>
    </View>}
  </BottomSheet>;
}
const styles = StyleSheet.create({
  error: { color: colors.danger },
  settingsLink: { color: colors.green, fontFamily: fonts.semibold, textDecorationLine: 'underline' },
  searchStatus: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  invalid: { borderColor: colors.danger },
  phoneRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  prefix: { color: colors.text, borderRightWidth: 1, borderRightColor: colors.lineStrong, paddingRight: 10 },
  phoneInput: { flex: 1, minHeight: 46, color: colors.text, paddingVertical: 0 },
});

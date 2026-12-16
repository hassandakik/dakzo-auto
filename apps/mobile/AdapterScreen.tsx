import { useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import type { Locale } from '@dakzo/core';
import type { AdapterControllerView } from './src/adapter/contracts.ts';
import { adapterIssueText, adapterPhaseText, adapterRadioText, adapterText, type AdapterCopyKey } from './src/adapter/adapter-i18n.ts';
import { adapterUi, displayAdapterText } from './src/adapter/adapter-ui.ts';
import { Button, s } from './src/native-components.tsx';

type Props = { controller: AdapterControllerView; locale: Locale; offline: boolean };

export default function AdapterScreen({ controller, locale, offline }: Props) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [scanAttempted, setScanAttempted] = useState(false);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const ui = adapterUi(state, scanAttempted);
  const t = (key: AdapterCopyKey) => adapterText(locale, key);
  const rtl = locale === 'ar';
  const textStyle = rtl ? s.rtlText : undefined;
  const rowStyle = rtl ? s.rtlRow : undefined;
  const run = (action: () => Promise<unknown>) => { void action().catch(() => { /* The controller publishes a bounded issue code. */ }); };
  const title = !state.access ? t('accessTitle') : !state.foreground ? t('paused') : state.phase === 'ready' && !ui.ready ? t('error') : adapterPhaseText(locale, state.phase);
  const settingsAvailable = state.issue === 'permission_denied' || state.radio === 'unauthorized' || state.issue === 'location_unavailable';
  const when = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(locale === 'ar' ? 'ar-LB' : locale === 'fr' ? 'fr-FR' : 'en-US') : '—';
  const name = (value: string | null) => displayAdapterText(value) === '—' ? t('unnamed') : displayAdapterText(value);
  const identifier = (value: string) => displayAdapterText(value).slice(-8);
  const startScan = () => { setScanAttempted(true); setSettingsFailed(false); run(() => controller.scan()); };
  const openSettings = () => { setSettingsFailed(false); void Linking.openSettings().catch(() => setSettingsFailed(true)); };
  const metadata = (key: AdapterCopyKey, value: string | null) => <View key={key} style={s.field}><Text style={[s.label, textStyle]}>{t(key)}</Text><Text selectable style={[s.mono, a.identifier]}>{displayAdapterText(value)}</Text></View>;

  return <View style={s.stack} testID="adapter-panel">
    <Text accessibilityRole="header" testID="adapter-screen" style={[s.heading, textStyle]}>{t('connection')}</Text>
    {offline ? <View style={s.notice} testID="adapter-offline"><Text style={[s.body, textStyle]}>{t('offline')}</Text></View> : null}

    <View style={s.card} testID="adapter-status-card">
      <View style={[s.titleRow, rowStyle]}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite" testID="adapter-status" style={[s.cardTitle, s.flex, textStyle]}>{title}</Text>
        {ui.busy ? <ActivityIndicator color="#0B7768" /> : null}
      </View>
      <Text testID="adapter-radio" style={[s.help, textStyle]}>{t('radio')}: {adapterRadioText(locale, state.radio)}</Text>
      {state.selected ? <View style={s.field}><Text style={[s.label, textStyle]}>{t('selected')}</Text><Text style={[s.body, a.identifier]}>{name(state.selected.name)}</Text><Text style={[s.help, textStyle]}>{t('deviceId')}: <Text style={[s.mono, a.identifier]}>{identifier(state.selected.id)}</Text></Text></View> : null}
      {state.issue ? <View accessibilityLiveRegion="polite" style={state.issue === 'cancelled' || state.issue === 'backgrounded' ? s.notice : s.errorNotice} testID="adapter-issue"><Text style={[s.body, textStyle]}>{adapterIssueText(locale, state.issue)}</Text></View> : !state.access ? <Text style={[s.help, textStyle]}>{t('access_required')}</Text> : !state.foreground ? <Text style={[s.help, textStyle]}>{t('backgrounded')}</Text> : null}
      {state.phase === 'scanning' ? <Text style={[s.help, textStyle]}>{t('searchHelp')}</Text> : null}
      {ui.canCancel ? <Button id="adapter-stop" secondary onPress={() => run(() => state.phase === 'preparing' || state.phase === 'scanning' ? controller.stopScan() : controller.disconnect())}>{state.phase === 'preparing' || state.phase === 'scanning' ? t('stop') : t('cancel')}</Button> : null}
      {ui.canDisconnect && !ui.canCancel ? <Button id="adapter-disconnect" secondary onPress={() => run(() => controller.disconnect())}>{t('disconnect')}</Button> : null}
      {!ui.busy && state.phase !== 'ready' ? <Button id="adapter-scan" disabled={!ui.canScan} onPress={startScan}>{t('find')}</Button> : null}
      {ui.canReconnect ? <Button id="adapter-reconnect" secondary onPress={() => run(() => controller.reconnect())}>{t('reconnect')}</Button> : null}
      {settingsAvailable ? <Button id="adapter-settings" secondary onPress={openSettings}>{t('settings')}</Button> : null}
      {settingsFailed ? <Text accessibilityLiveRegion="polite" style={[s.help, textStyle]}>{t('settingsFailed')}</Text> : null}
    </View>

    {ui.ready && state.identity ? <View style={s.card} testID="adapter-identity">
      <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('reportedIdentity')}</Text>
      <Text style={[s.help, textStyle]}>{t('readyHelp')}</Text>
      {metadata('model', state.identity.model)}
      {metadata('manufacturer', state.identity.manufacturer)}
      {metadata('firmware', state.identity.firmware)}
      {metadata('bluetoothFirmware', state.identity.bluetoothFirmware)}
      {metadata('chip', state.identity.chip)}
      {metadata('hardware', state.identity.hardwareRevision)}
      <Text style={[s.help, textStyle]}>{t('connectedAt')}: {when(state.connectedAt)}</Text>
    </View> : null}

    {!ui.ready && state.candidates.length > 0 && state.access ? <View style={s.stack} testID="adapter-candidates">
      <Text accessibilityRole="header" style={[s.subheading, textStyle]}>{t('nearby')}</Text>
      <Text style={[s.help, textStyle]}>{t('candidateHelp')}</Text>
      {state.candidates.map((candidate, index) => <View key={candidate.id} style={s.card} testID={'adapter-candidate-' + index}>
        <Text style={[s.cardTitle, a.identifier]}>{name(candidate.name)}</Text>
        <Text style={[s.help, textStyle]}>{t('deviceId')}: <Text style={[s.mono, a.identifier]}>{identifier(candidate.id)}</Text></Text>
        <Button id={'adapter-connect-' + index} disabled={!ui.canConnect} onPress={() => run(() => controller.connect(candidate.id))}>{t('connect')}</Button>
      </View>)}
    </View> : null}
    {ui.emptyScan ? <View style={s.notice} testID="adapter-empty"><Text style={[s.cardTitle, textStyle]}>{t('noDevices')}</Text><Text style={[s.body, textStyle]}>{t('noDevicesHelp')}</Text></View> : null}

    <View style={s.card} testID="adapter-profile">
      <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('profile')}</Text>
      <Text style={[s.body, a.identifier]}>{t('profileName')}</Text>
      <Text style={[s.help, textStyle]}>{t('profileHelp')}</Text>
      <Text style={[s.localTag, textStyle]}>{t('physicalPending')}</Text>
      <Text style={[s.help, textStyle]}>{t('physicalHelp')}</Text>
    </View>
    <Text style={[s.help, textStyle]}>{t('localConnection')} {t('reconnectHelp')}</Text>
  </View>;
}

const a = StyleSheet.create({ identifier: { writingDirection: 'ltr', textAlign: 'left' } });

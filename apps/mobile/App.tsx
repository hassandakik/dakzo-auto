import { useState } from 'react';
import { Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import NativeApp from './NativeApp';
import DemoApp from './DemoApp';

/** Real accounts open first. Fictional diagnostics require the explicit separate demo. */
export default function App() {
  const [demo, setDemo] = useState(false);
  if (!demo) return <NativeApp onDemo={() => setDemo(true)} />;
  return <View style={styles.full}><SafeAreaView style={styles.bar}><Pressable accessibilityRole="button" testID="close-demo" onPress={() => setDemo(false)} style={styles.button}><Text style={styles.text}>← DAKZO Auto · Back / Retour / عودة</Text></Pressable></SafeAreaView><DemoApp /></View>;
}
const styles = StyleSheet.create({ full: { flex: 1 }, bar: { backgroundColor: '#142C3B' }, button: { minHeight: 48, padding: 14, justifyContent: 'center' }, text: { color: '#FFF', fontSize: 15, fontWeight: '700' } });

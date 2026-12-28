import React, { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { extract, type ExtractResult, type Extractor } from '@rosswaycaster/funcs-react-native'

const initial = 'Roasted 320 grams of washed Colombia.'

export default function App() {
  const [model, setModel] = useState<Extractor>()
  const [note, setNote] = useState(initial)
  const [result, setResult] = useState<ExtractResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)

  useEffect(() => {
    let active = true
    const session = extract.create('coffee.mobile.json')
    async function start() {
      try {
        const engine = await session
        if (!active) return
        setModel(engine)
        const first = await engine.run(initial)
        if (active) setResult(first)
      } catch (e) {
        if (active) setError(String(e))
      } finally {
        if (active) setBusy(false)
      }
    }
    void start()
    return () => {
      active = false
      void session.then(engine => engine.dispose()).catch(() => {})
    }
  }, [])

  async function parse() {
    if (!model || busy) return
    setBusy(true)
    setError('')
    try {
      setResult(await model.run(note))
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const disabled = !model || busy || !note.trim()
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.label}>FUNCS   /   ON DEVICE</Text>
      <Text style={styles.title}>Roast log</Text>
      <TextInput
        accessibilityLabel="Roasting note"
        style={styles.input}
        value={note}
        onChangeText={value => { setNote(value); setResult(undefined) }}
        multiline
        editable={!busy}
      />
      <Pressable accessibilityRole="button" disabled={disabled} onPress={parse}
        style={[styles.button, disabled && { opacity: 0.5 }]}>
        <Text style={styles.action}>{busy ? 'Reading…' : 'Read note'}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {result && <View accessibilityLiveRegion="polite">
        {['origin', 'process', 'grams'].map(key => (
          <View key={key} style={styles.row}>
            <Text style={styles.key}>{key}</Text>
            <Text style={styles.value}>{String(result.fields[key] ?? '—')}</Text>
          </View>
        ))}
        <Text style={styles.hint}>{result.status === 'resolved'
          ? 'Check the extracted fields against your note.'
          : result.question || 'Some details are unclear. Try adding more information.'}</Text>
      </View>}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { backgroundColor: '#fbf6ed' },
  content: { paddingHorizontal: 24, paddingTop: 96, paddingBottom: 48 },
  label: { color: '#a44224', fontSize: 13, fontWeight: '700', letterSpacing: 1.5 },
  title: { color: '#33221a', fontWeight: '700', fontSize: 44, letterSpacing: -1.5, marginVertical: 20 },
  input: { backgroundColor: 'white', color: '#33221a', borderWidth: 1, borderColor: '#ded5c4',
    borderRadius: 14, padding: 18, minHeight: 112, textAlignVertical: 'top', fontSize: 19, lineHeight: 28 },
  button: { padding: 16, marginTop: 12, marginBottom: 24, backgroundColor: '#963b20', borderRadius: 14 },
  action: { textAlign: 'center', color: 'white', fontSize: 17, fontWeight: '600' },
  row: { flexDirection: 'row', paddingVertical: 18, borderBottomWidth: 1, borderColor: '#ded5c4' },
  key: { color: '#6c594c', fontSize: 18, textTransform: 'capitalize', width: '35%' },
  value: { flex: 1, textAlign: 'right', color: '#33221a', fontSize: 18, fontWeight: '600' },
  hint: { color: '#6c594c', fontSize: 15, marginTop: 24, lineHeight: 22 },
  error: { color: '#963b20', fontSize: 16 }
})

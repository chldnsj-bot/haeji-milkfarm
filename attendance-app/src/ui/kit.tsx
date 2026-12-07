import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

export const C = {
  bg: '#F3F6F4',
  card: '#FFFFFF',
  primary: '#1B7F5C',
  primarySoft: '#E3F2EC',
  text: '#16211C',
  sub: '#5D6B64',
  line: '#DCE3DF',
  danger: '#C0392B',
  dangerSoft: '#FBEAE8',
  warn: '#B7791F',
  warnSoft: '#FFF6E0',
};

export function Section({ title, hint, children, right }: {
  title: string; hint?: string; children: ReactNode; right?: ReactNode;
}) {
  return (
    <View style={s.section}>
      <View style={s.sectionHead}>
        <Text style={s.sectionTitle}>{title}</Text>
        {right}
      </View>
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
      {children}
    </View>
  );
}

export function Button({ title, onPress, variant = 'primary', disabled, big }: {
  title: string; onPress: () => void; variant?: 'primary' | 'outline' | 'danger' | 'ghost';
  disabled?: boolean; big?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.btn,
        big && s.btnBig,
        variant === 'primary' && { backgroundColor: C.primary },
        variant === 'danger' && { backgroundColor: C.danger },
        variant === 'outline' && { borderWidth: 1.5, borderColor: C.primary, backgroundColor: C.card },
        variant === 'ghost' && { backgroundColor: 'transparent', paddingHorizontal: 8 },
        (pressed || disabled) && { opacity: 0.6 },
      ]}
    >
      <Text
        style={[
          s.btnText,
          big && { fontSize: 18 },
          (variant === 'outline' || variant === 'ghost') && { color: C.primary },
          variant === 'ghost' && { fontWeight: '600' },
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, small }: {
  label: string; selected: boolean; onPress: () => void; small?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[s.chip, small && s.chipSmall, selected && { backgroundColor: C.primary, borderColor: C.primary }]}
    >
      <Text style={[s.chipText, small && { fontSize: 13 }, selected && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, style, inputStyle, ...props }: TextInputProps & { label: string; inputStyle?: object }) {
  return (
    <View style={[{ flex: 1, minWidth: 90 }, style as object]}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor="#9AA6A0" style={[s.input, inputStyle]} {...props} />
    </View>
  );
}

export const s = StyleSheet.create({
  section: {
    backgroundColor: C.card,
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: C.text },
  hint: { fontSize: 13, color: C.sub, lineHeight: 19 },
  btn: {
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnBig: { paddingVertical: 16 },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  chip: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  chipSmall: { paddingVertical: 6, paddingHorizontal: 10 },
  chipText: { fontSize: 14, color: C.text },
  label: { fontSize: 12, color: C.sub, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: C.text,
    backgroundColor: '#FAFCFB',
  },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' },
  item: { borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, gap: 10 },
});

import type { Icon } from 'phosphor-react-native';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
  type TextInputProps,
} from 'react-native';

const day = {
  paper: '#ffffff',
  surface: '#f2f5f6',
  text: '#1c252a',
  muted: '#586671',
  line: '#dbe0e5',
  accent: '#006450',
  selected: '#d9f4eb',
  onAccent: '#ffffff',
  danger: '#aa3427',
};
const night: typeof day = {
  paper: '#171b20',
  surface: '#242b32',
  text: '#edf1f4',
  muted: '#b0baca',
  line: '#3d464e',
  accent: '#83dfbf',
  selected: '#154438',
  onAccent: '#102b24',
  danger: '#ffaea1',
};

export function usePalette() {
  return useColorScheme() === 'dark' ? night : day;
}

export const s = StyleSheet.create({
  flex: { flex: 1 },
  fill: { flex: 1, width: '100%', maxWidth: 900, alignSelf: 'center' },
  page: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 22, gap: 16 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
    gap: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  stack: { gap: 6 },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.5 },
  item: { fontSize: 17, fontWeight: '600', lineHeight: 25 },
  meta: { fontSize: 14, lineHeight: 21 },
  button: {
    minHeight: 44,
    minWidth: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  field: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 48,
    fontSize: 16,
  },
  cell: {
    marginHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 18,
    gap: 8,
  },
  notice: { marginHorizontal: 16, paddingVertical: 10, fontSize: 15, lineHeight: 22 },
});

type ButtonProps = {
  icon?: Icon;
  title: string;
  iconOnly?: boolean;
  selected?: boolean;
  disabled?: boolean;
  tone?: 'primary' | 'subtle' | 'danger';
  onPress: () => void;
};

export function Button({
  icon: Glyph,
  title,
  iconOnly,
  selected,
  disabled,
  tone,
  onPress,
}: ButtonProps) {
  const c = usePalette();
  const color =
    tone === 'primary' ? c.onAccent : tone === 'danger' ? c.danger : selected ? c.accent : c.text;
  const backgroundColor =
    tone === 'primary'
      ? c.accent
      : selected
        ? c.selected
        : tone === 'subtle'
          ? c.surface
          : 'transparent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        {
          backgroundColor,
          paddingHorizontal: iconOnly ? 0 : 14,
          opacity: disabled ? 0.45 : pressed ? 0.68 : 1,
        },
      ]}
    >
      {Glyph && <Glyph size={22} weight={selected ? 'fill' : 'regular'} color={color} />}
      {!iconOnly && (
        <Text style={{ color, fontSize: 16, fontWeight: '600', flexShrink: 1 }}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  const c = usePalette();
  return (
    <View style={s.stack}>
      <Text style={[s.meta, { color: c.muted }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={c.muted}
        {...input}
        style={[s.field, { color: c.text, backgroundColor: c.surface }, input.style]}
      />
    </View>
  );
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

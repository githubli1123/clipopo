import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { BookmarkSimpleIcon } from 'phosphor-react-native';
import { signIn, type Session } from '../api';
import { saveSession } from '../session';
import { Button, Field, message, s, usePalette } from '../ui';

export function Login({
  onLogin,
  initialError,
}: {
  onLogin: (session: Session) => void;
  initialError: string;
}) {
  const c = usePalette();
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await signIn(
        server,
        email,
        password,
        Platform.OS === 'ios' ? 'Clipopo iOS' : 'Clipopo Android',
        register ? invite : undefined,
      );
      await saveSession(result);
      onLogin(result);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}
      >
        <View style={[s.page, { maxWidth: 480, gap: 20 }]}>
          <View style={s.row}>
            <BookmarkSimpleIcon size={34} color={c.accent} weight="fill" />
            <Text style={[s.title, { color: c.text }]}>Clipopo</Text>
          </View>
          <Text style={[s.item, { color: c.text }]}>
            {register ? '创建账号' : '登录你的资料库'}
          </Text>
          <Field
            label="服务器"
            value={server}
            onChangeText={setServer}
            keyboardType="url"
            placeholder="https://…"
            editable={!busy}
          />
          <Field
            label="邮箱"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoComplete="email"
            editable={!busy}
          />
          <Field
            label="密码"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete={register ? 'new-password' : 'current-password'}
            editable={!busy}
          />
          {register && (
            <Field
              label="邀请码（如需要）"
              value={invite}
              onChangeText={setInvite}
              editable={!busy}
            />
          )}
          {error ? (
            <Text accessibilityRole="alert" style={{ color: c.danger }}>
              {error}
            </Text>
          ) : null}
          <Button
            title={busy ? '正在连接…' : register ? '注册并登录' : '登录'}
            tone="primary"
            disabled={busy || !email || !password || !server}
            onPress={() => void submit()}
          />
          <Button
            title={register ? '已有账号，返回登录' : '注册新账号'}
            disabled={busy}
            onPress={() => {
              setRegister(!register);
              setError('');
            }}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

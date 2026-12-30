import { extractHttpUrlsFromBatchInput, type SubmitClipJobResult } from '@clipopo/shared';
import { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { CheckSquareIcon, SquareIcon } from 'phosphor-react-native';
import { Button, Field, s, usePalette } from '../ui';

interface Props {
  busy: boolean;
  onCancel: () => void;
  submit: (url: string, id?: string) => Promise<SubmitClipJobResult>;
  onShow: (id?: string) => void;
  run: (action: () => Promise<void>) => void;
}

export function Capture({ busy, onCancel, submit, onShow, run }: Props) {
  const c = usePalette();
  const [text, setText] = useState('');
  const [excluded, setExcluded] = useState(new Set<string>());
  const [sent, setSent] = useState(new Set<string>());
  const [duplicate, setDuplicate] = useState<{ url: string; id: string }>();
  const urls = useMemo(() => extractHttpUrlsFromBatchInput(text), [text]);
  const pending = urls.filter((url) => !excluded.has(url) && !sent.has(url));

  async function send(replace?: string) {
    for (const url of pending) {
      const result = await submit(url, url === duplicate?.url ? replace : undefined);
      if (result.code === 'DUPLICATE_BOOKMARK') {
        setDuplicate({ url, id: result.docId });
        return;
      }
      setSent((current) => new Set(current).add(url));
      setDuplicate(undefined);
    }
    onShow();
  }

  return (
    <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
      <View style={s.row}>
        <Text style={[s.title, s.flex, { color: c.text }]}>剪藏链接</Text>
        <Button title="关闭" disabled={busy} onPress={onCancel} />
      </View>
      <Field
        label="粘贴链接或分享文字"
        placeholder="https://…"
        value={text}
        editable={!busy && !duplicate}
        multiline
        style={{ minHeight: 112, textAlignVertical: 'top' }}
        onChangeText={(value) => {
          setText(value);
          setExcluded(new Set());
        }}
      />
      {urls.map((url) => (
        <Button
          key={url}
          icon={excluded.has(url) ? SquareIcon : CheckSquareIcon}
          selected={!excluded.has(url)}
          title={sent.has(url) ? '已提交 · ' + url : url}
          disabled={busy || sent.has(url) || !!duplicate}
          onPress={() => {
            const next = new Set(excluded);
            if (!next.delete(url)) next.add(url);
            setExcluded(next);
          }}
        />
      ))}
      {duplicate ? (
        <View style={s.stack}>
          <Text style={[s.item, { color: c.text }]}>该链接已收藏</Text>
          <Text style={[s.meta, { color: c.muted }]}>{duplicate.url}</Text>
          <Button
            disabled={busy}
            title="查看原文档"
            tone="primary"
            onPress={() => onShow(duplicate.id)}
          />
          <Button
            disabled={busy}
            title="重新抓取并覆盖，保留上一版"
            tone="subtle"
            onPress={() => run(() => send(duplicate.id))}
          />
          <Button
            disabled={busy}
            title="跳过这条"
            onPress={() => {
              setExcluded(new Set(excluded).add(duplicate.url));
              setDuplicate(undefined);
            }}
          />
        </View>
      ) : (
        <Button
          title={busy ? '正在提交…' : '提交剪藏（' + pending.length + '）'}
          tone="primary"
          disabled={busy || !pending.length}
          onPress={() => run(() => send())}
        />
      )}
    </ScrollView>
  );
}

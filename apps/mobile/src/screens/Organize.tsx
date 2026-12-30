import type { CloudDocument, PatchDocumentMetadataRequest } from '@clipopo/shared';
import { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { ArrowLeftIcon, TrashIcon } from 'phosphor-react-native';
import { organize } from '../library';
import { Button, Field, message, s, usePalette } from '../ui';

export function Organize({
  doc,
  folders,
  busy,
  onBack,
  onSave,
  onRemove,
}: {
  doc: CloudDocument;
  folders: string[];
  busy: boolean;
  onBack: () => void;
  onSave: (patch: PatchDocumentMetadataRequest) => void;
  onRemove: () => void;
}) {
  const c = usePalette();
  const [path, setPath] = useState(doc.folderPath ?? '');
  const [tags, setTags] = useState(doc.tags.join('，'));
  const [error, setError] = useState('');
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
      <View style={s.row}>
        <Button title="返回" icon={ArrowLeftIcon} iconOnly disabled={busy} onPress={onBack} />
        <Text style={[s.item, { color: c.text }]}>整理文档</Text>
      </View>
      <Text numberOfLines={2} style={[s.item, { color: c.text }]}>
        {doc.title}
      </Text>
      <Field
        label="目录 · 最多三层，留空移回根目录"
        placeholder="工作/阅读/摘录"
        value={path}
        onChangeText={setPath}
      />
      <View style={s.wrap}>
        {['', ...folders].map((folder) => (
          <Button
            key={folder}
            tone="subtle"
            title={folder || '根目录'}
            selected={folder === path}
            onPress={() => setPath(folder)}
          />
        ))}
      </View>
      <Field label="标签 · 逗号分隔" value={tags} onChangeText={setTags} multiline />
      {error ? (
        <Text accessibilityRole="alert" style={{ color: c.danger }}>
          {error}
        </Text>
      ) : null}
      <Button
        title="保存更改"
        tone="primary"
        disabled={busy}
        onPress={() => {
          try {
            onSave(organize(doc, path, tags));
          } catch (e) {
            setError(message(e));
          }
        }}
      />
      <Button
        title="移入回收站"
        tone="danger"
        icon={TrashIcon}
        disabled={busy}
        onPress={() =>
          Alert.alert('移入回收站？', '30 天内可以恢复。', [
            { text: '取消', style: 'cancel' },
            { text: '移入回收站', style: 'destructive', onPress: onRemove },
          ])
        }
      />
    </ScrollView>
  );
}

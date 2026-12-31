import { collectDocumentAssetHashes, type CloudDocument } from '@clipopo/shared';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Text, View } from 'react-native';
import { WebView, type WebViewProps } from 'react-native-webview';
import { ArrowLeftIcon, ArrowsClockwiseIcon } from 'phosphor-react-native';
import { SessionExpired, type MobileClient } from '../api';
import { playerControls, readingHtml, webLink } from '../reader/html';
import { Button, message, s, usePalette } from '../ui';

// On iOS react-native-webview only installs end-of-document scripts with a message bridge.
// Our listeners can run at document start without exposing a bridge to the page.
const readerScript: Pick<
  WebViewProps,
  'injectedJavaScriptBeforeContentLoaded' | 'injectedJavaScript'
> =
  Platform.OS === 'ios'
    ? { injectedJavaScriptBeforeContentLoaded: playerControls }
    : { injectedJavaScript: playerControls };

interface ReaderProps {
  doc: CloudDocument;
  client: MobileClient;
  onClose: () => void;
  onEdit: () => void;
  onError: (error: unknown) => void;
}

export function Reader({ doc, client, onClose, onEdit, onError }: ReaderProps) {
  const c = usePalette();
  const [source, setSource] = useState<{ html: string }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      setError('');
      const hashes = collectDocumentAssetHashes([], doc.contentMd, doc.mediaManifest);
      const urls = new Map<string, string>();
      const failures: string[] = [];
      for (let i = 0; i < hashes.length && active; i += 6) {
        await Promise.all(
          hashes.slice(i, i + 6).map(async (hash) => {
            try {
              const signed = await client.asset(hash);
              urls.set(hash, signed.url);
            } catch (e) {
              if (e instanceof SessionExpired) throw e;
              failures.push(message(e));
            }
          }),
        );
      }
      if (!active) return;
      if (failures.length) setError(failures.length + ' 个附件无法读取，' + failures[0]);
      setSource({ html: readingHtml(doc, urls) });
    }
    void load().catch((e: unknown) => {
      if (!active) return;
      if (e instanceof SessionExpired) onError(e);
      else setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [doc, client, revision, onError]);
  return (
    <View style={s.flex}>
      <View style={s.head}>
        <Button icon={ArrowLeftIcon} iconOnly title="返回" onPress={onClose} />
        <Text style={[s.meta, s.flex, { color: c.muted }]} numberOfLines={1}>
          {doc.deletedAt ? '回收站' : doc.folderPath || '资料库'}
        </Text>
        <Button
          icon={ArrowsClockwiseIcon}
          iconOnly
          title="刷新阅读页和附件"
          onPress={() => setRevision((v) => v + 1)}
        />
        <Button title={doc.deletedAt ? '恢复' : '整理'} onPress={onEdit} />
      </View>
      {error ? (
        <Text style={[s.notice, { color: c.danger }]} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {source ? (
        <WebView
          source={source}
          startInLoadingState
          renderLoading={() => (
            <View
              style={{
                position: 'absolute',
                inset: 0,
                backgroundColor: c.paper,
                justifyContent: 'center',
              }}
            >
              <ActivityIndicator color={c.accent} accessibilityLabel="正在打开正文" />
            </View>
          )}
          style={{ backgroundColor: c.paper }}
          allowsInlineMediaPlayback
          {...readerScript}
          originWhitelist={['*']}
          allowFileAccess={false}
          javaScriptCanOpenWindowsAutomatically={false}
          domStorageEnabled={false}
          cacheEnabled={false}
          onError={(event) => setError(event.nativeEvent.description)}
          onShouldStartLoadWithRequest={({ url }) => {
            if (url === 'about:blank') return true;
            const safe = webLink(url);
            if (safe) void Linking.openURL(safe).catch((e: unknown) => setError(message(e)));
            return false;
          }}
        />
      ) : (
        !error && <ActivityIndicator color={c.accent} />
      )}
    </View>
  );
}
